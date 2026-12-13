// 依存の入れ方が、package.json の allowScripts で許したパッケージのインストール時のスクリプトだけを動かすことを、本物の npm で
// 確かめる。依存の入れ直し（kit/npm.ts の cleanInstall。kit/npm-install.mjs が使う）と、このリポジトリの .npmrc を読む
// npm install・npm ci（依存を足すとき、最初の準備、CI）。一時的なディレクトリに、レジストリに無いローカルのパッケージ（file:）を
// 依存に持つプロジェクトを作るので、レジストリには問い合わせない
import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../kit/config.ts";
import { cleanInstall, type Npm } from "../kit/npm.ts";

const VERSION = "1.0.0";
/**
 * このリポジトリの .npmrc（npm install・npm ci が読む、プロジェクトの設定）。一時のプロジェクトにも同じものを置く。
 * 無ければ空（npm の既定のままになり、止まることを確かめるテストが落ちる）
 */
const NPMRC = (() => {
  const path = fileURLToPath(new URL("../.npmrc", import.meta.url));
  return existsSync(path) ? readFileSync(path, "utf8") : "";
})();
/** npm rebuild で止まったときの理由（載っていないパッケージで止まることと、人に判断を求めることを伝える） */
const REBUILD_FAILED =
  /npm rebuild[^\n]*失敗しました。package\.json の allowScripts に載っていないパッケージが[^\n]*動かさずに止まります[^\n]*人に判断を求めて[^\n]*依存のファイルの変更/;
/** Windows の npm は .cmd なのでシェルを通す（引数は固定の文字列だけ） */
const shell = platform() === "win32";
/**
 * 呼び出し元の環境変数から、npm の設定（npm_config_*。npm run check などの呼び出し元の npm が渡す）を除いたもの。
 * テストの型では Workers の型が process を any にするので、unknown で受けて形を確かめる
 */
const inheritedEnv = (() => {
  const proc: unknown = process;
  const source = isRecord(proc) && isRecord(proc["env"]) ? proc["env"] : {};
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && !/^npm_config_/i.test(key)) env[key] = value;
  }
  return env;
})();

/** 一時のプロジェクトの作り方 */
type Setup = {
  /** packages/ に置くパッケージ（postinstall で、自分のディレクトリに印のファイル ran を書く） */
  packages: string[];
  /** 依存に持ち、package-lock.json に載せるもの（packages の一部） */
  dependencies: string[];
  /** package.json の allowScripts にそのまま書く */
  allowScripts: Record<string, boolean>;
  /** プロジェクトの .npmrc の中身（無ければ置かない） */
  npmrc?: string;
};

/** 一時のプロジェクトで npm を動かし、結果を見る */
type Project = {
  /** npm を引数で動かす（出力は output に足す） */
  npm: (args: string[]) => SpawnSyncReturns<string>;
  /** ここまでの npm の出力 */
  output: () => string;
  /** パッケージのインストール時のスクリプトが動いたか */
  ran: (name: string) => boolean;
  /** ルートの prepare（印のファイル prepared を書く）が動いたか */
  prepared: () => boolean;
  /** 今の package.json の dependencies */
  dependencies: () => unknown;
};

/** setup のとおりの一時のプロジェクトを作って fn を動かし、終わったら消す */
function inProject(setup: Setup, fn: (project: Project) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "kit-npm-install-"));
  try {
    const dependencies = Object.fromEntries(setup.dependencies.map((name) => [name, `file:packages/${name}`]));
    const write = (path: string, value: unknown) =>
      writeFileSync(join(dir, path), typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
    for (const name of setup.packages) {
      mkdirSync(join(dir, "packages", name), { recursive: true });
      write(`packages/${name}/package.json`, {
        name,
        version: VERSION,
        scripts: { postinstall: "node postinstall.js" },
      });
      write(`packages/${name}/postinstall.js`, 'require("node:fs").writeFileSync("ran", "");\n');
    }
    const root = { name: "fixture", version: VERSION, dependencies };
    const scripts = { prepare: "node prepare.js" };
    write("package.json", { ...root, private: true, scripts, allowScripts: setup.allowScripts });
    write("prepare.js", 'require("node:fs").writeFileSync("prepared", "");\n');
    const locked = setup.dependencies.map((name): [string, object] => [
      `node_modules/${name}`,
      { version: VERSION, resolved: `file:packages/${name}`, hasInstallScript: true },
    ]);
    write("package-lock.json", {
      ...root,
      lockfileVersion: 3,
      requires: true,
      packages: { "": root, ...Object.fromEntries(locked) },
    });
    if (setup.npmrc !== undefined) write(".npmrc", setup.npmrc);
    // 呼び出し元の npm（npm run check など）の設定と、手元の利用者の設定（~/.npmrc と、npm の入った場所の全体の設定）を
    // 引き継がない。file: のパッケージは、レジストリのパッケージと同じく node_modules の中に写す（リンクにしない）
    const env = {
      ...inheritedEnv,
      npm_config_userconfig: join(dir, "user.npmrc"),
      npm_config_globalconfig: join(dir, "global.npmrc"),
      npm_config_cache: join(dir, "cache"),
      npm_config_offline: "true",
      npm_config_install_links: "true",
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    };
    let output = "";
    fn({
      npm: (args) => {
        const r = spawnSync("npm", args, { cwd: dir, env, encoding: "utf8", shell });
        output += `${r.stdout}${r.stderr}`;
        return r;
      },
      output: () => output,
      ran: (name) => existsSync(join(dir, "node_modules", name, "ran")),
      prepared: () => existsSync(join(dir, "prepared")),
      dependencies: () => {
        const pkg: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
        return isRecord(pkg) ? pkg["dependencies"] : undefined;
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 入れ直した結果。problem は cleanInstall が返した止める理由、npm は渡した引数の順、output は npm の出力 */
type Result = { problem: string | null; npm: string[]; output: string; ran: (name: string) => boolean };

/** names のパッケージを依存に持つプロジェクト（.npmrc は置かない）を作り、cleanInstall で入れ直す */
function install(names: string[], allowScripts: Record<string, boolean>): Result {
  let result: Result = { problem: null, npm: [], output: "", ran: () => false };
  inProject({ packages: names, dependencies: names, allowScripts }, (project) => {
    const calls: string[] = [];
    const problem = cleanInstall({
      run: (args) => {
        calls.push(args.join(" "));
        // 署名の確かめはレジストリに問い合わせるので、レジストリに無いパッケージだけのこのプロジェクトでは飛ばす
        return args[0] === "audit" || project.npm(args).status === 0;
      },
      read: (args) => {
        const r = project.npm(args);
        return r.status === 0 ? r.stdout : null;
      },
    });
    // プロジェクトは fn の後に消すので、印は今のうちに読む
    const ran = new Set(names.filter((name) => project.ran(name)));
    result = { problem, npm: calls, output: project.output(), ran: (name) => ran.has(name) };
  });
  return result;
}

const npmVersion = spawnSync("npm", ["--version"], { encoding: "utf8", shell }).stdout.trim();

test("allowScripts に載っていないパッケージがインストール時のスクリプトを持てば、どのスクリプトも動かさずに止まる", () => {
  const r = install(["allowed", "unlisted"], { "file:packages/allowed": true });
  assert.ok(!r.ran("unlisted"), `載っていないパッケージのスクリプトが動いた（npm ${npmVersion}）\n${r.output}`);
  assert.ok(!r.ran("allowed"), "許したものも、止まる前には動かさない");
  assert.match(r.problem ?? "", REBUILD_FAILED);
  assert.match(r.output, /unlisted@1\.0\.0/, "どのパッケージを許すか判断できるように、npm が一覧を出す");
  assert.deepEqual(
    r.npm,
    ["ci --ignore-scripts", "audit signatures", "rebuild --strict-allow-scripts"],
    "スクリプトを止めて入れ、署名を確かめてから、スクリプトを動かす",
  );
});

test("allowScripts で許したパッケージのスクリプトは動き、false で断ったものは動かさずに入れ終える", () => {
  const r = install(["allowed", "denied"], { "file:packages/allowed": true, "file:packages/denied": false });
  assert.equal(r.problem, null, r.output);
  assert.ok(r.ran("allowed"), `許したパッケージのスクリプトが動かない\n${r.output}`);
  assert.ok(!r.ran("denied"), "断ったパッケージのスクリプトは動かさない");
});

test("このリポジトリの .npmrc のもとでは、npm install <パッケージ> で足すものに allowScripts に載っていないパッケージがあれば、どのスクリプトも動かさずに止まる", () => {
  const setup = { packages: ["allowed", "unlisted"], dependencies: [], npmrc: NPMRC };
  inProject({ ...setup, allowScripts: { "file:packages/allowed": true } }, (p) => {
    const r = p.npm(["install", "file:packages/allowed", "file:packages/unlisted"]);
    assert.ok(!p.ran("unlisted"), `載っていないパッケージのスクリプトが動いた（npm ${npmVersion}）\n${p.output()}`);
    assert.ok(!p.ran("allowed"), "許したものも、止まる前には動かさない");
    assert.notEqual(r.status, 0, `止まらずに入れた\n${p.output()}`);
    assert.match(p.output(), /unlisted@1\.0\.0/, "どのパッケージを許すか判断できるように、npm が一覧を出す");
    assert.deepEqual(p.dependencies(), {}, "止まったら、package.json に依存を足さない");
  });
});

test("このリポジトリの .npmrc のもとでは、npm ci（CI の入れ方）も、allowScripts に載っていないパッケージがあれば、どのスクリプトも動かさずに止まる", () => {
  const names = ["allowed", "unlisted"];
  inProject(
    { packages: names, dependencies: names, allowScripts: { "file:packages/allowed": true }, npmrc: NPMRC },
    (p) => {
      const r = p.npm(["ci"]);
      assert.ok(!p.ran("unlisted"), `載っていないパッケージのスクリプトが動いた（npm ${npmVersion}）\n${p.output()}`);
      assert.ok(!p.ran("allowed"), "許したものも、止まる前には動かさない");
      assert.ok(!p.prepared(), "ルートの prepare も、止まる前には動かさない");
      assert.notEqual(r.status, 0, `止まらずに入れた\n${p.output()}`);
      assert.match(p.output(), /unlisted@1\.0\.0/, "どのパッケージを許すか判断できるように、npm が一覧を出す");
    },
  );
});

test("このリポジトリの .npmrc のもとでも、npm install・npm ci は、許したパッケージのスクリプトとルートの prepare を動かし、断ったものは動かさない", () => {
  const names = ["allowed", "denied"];
  const allowScripts = { "file:packages/allowed": true, "file:packages/denied": false };
  // 最初の準備（npm install）と CI（npm ci）
  for (const args of [["install"], ["ci"]]) {
    inProject({ packages: names, dependencies: names, allowScripts, npmrc: NPMRC }, (p) => {
      const what = `npm ${args.join(" ")}`;
      assert.equal(p.npm(args).status, 0, `${what}\n${p.output()}`);
      assert.ok(p.ran("allowed"), `${what} で、許したパッケージのスクリプトが動かない\n${p.output()}`);
      assert.ok(!p.ran("denied"), `${what} で、断ったパッケージのスクリプトが動いた`);
      // このリポジトリの prepare は、git のフック（.githooks）を有効にする
      assert.ok(p.prepared(), `${what} で、ルートの prepare が動かない\n${p.output()}`);
    });
  }
  // 依存を足すとき（npm install <パッケージ>）
  inProject({ packages: names, dependencies: [], allowScripts, npmrc: NPMRC }, (p) => {
    assert.equal(p.npm(["install", "file:packages/allowed", "file:packages/denied"]).status, 0, p.output());
    assert.ok(p.ran("allowed"), `足した、許したパッケージのスクリプトが動かない\n${p.output()}`);
    assert.ok(!p.ran("denied"), "足した、断ったパッケージのスクリプトは動かさない");
  });
});

/**
 * 偽の npm。`npm --version` には version を返し（読めなければ null）、先頭の語が failing の手順だけ失敗する。
 * 動かした手順（引数をつないだもの）を calls に残す
 */
const fakeNpm = (version: string | null, failing = "") => {
  const calls: string[] = [];
  const npm: Npm = {
    run: (args) => {
      calls.push(args.join(" "));
      return args[0] !== failing;
    },
    read: (args) => (args.join(" ") === "--version" ? version : null),
  };
  return { npm, calls };
};

test("入れ直しの途中で npm が失敗したら、その先は動かさずに止める理由を返す", () => {
  const cases: [string, RegExp][] = [
    ["ci", /npm ci が失敗しました。package-lock\.json が package\.json と合っているか/],
    ["audit", /npm audit signatures が失敗しました。署名の合わないパッケージは使わないで/],
    ["rebuild", REBUILD_FAILED],
  ];
  for (const [failing, expected] of cases) {
    const { npm, calls } = fakeNpm("11.21.3\n", failing);
    assert.match(cleanInstall(npm) ?? "", expected, failing);
    assert.equal(calls.at(-1)?.split(" ")[0], failing, `${failing} の後は npm を動かさない`);
  }
});

test("npm が 11.16.0 以上（npm rebuild が --strict-allow-scripts を守ると確かめた版）なら入れ直す", () => {
  for (const version of ["11.16.0\n", "11.16.1\n", "11.16.10\n", "11.17.0\n", "11.21.3\n", "12.0.0\n"]) {
    const { npm, calls } = fakeNpm(version);
    assert.equal(cleanInstall(npm), null, version.trim());
    assert.equal(calls.length, 3, version.trim());
  }
});

test("npm が 11.16.0 より古いか版を読めなければ、何も入れずに止める（知らない引数を、npm は警告だけで無視するため）", () => {
  const old = ["11.15.9\n", "11.15.20\n", "10.99.99\n", "10.20.0\n", "6.14.18\n", "11.16.0-pre\n"];
  for (const version of [...old, "v11.16.0\n", "11.16\n", "abc\n", "", null]) {
    const { npm, calls } = fakeNpm(version);
    assert.match(
      cleanInstall(npm) ?? "",
      /この npm（[^）]*）は[^\n]*止められない版です[^\n]*入れずに止めます[^\n]*11\.16\.0 以上に上げて/,
      String(version),
    );
    assert.deepEqual(calls, [], `npm ci も動かさない（${String(version)}）`);
  }
  // どの npm で止まったかを、止める理由に出す
  assert.match(cleanInstall(fakeNpm("10.8.2\n").npm) ?? "", /この npm（10\.8\.2）は/);
  assert.match(cleanInstall(fakeNpm(null).npm) ?? "", /この npm（版を読めません）は/);
});
