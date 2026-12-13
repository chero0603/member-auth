// 依存の入れ直し（kit/npm.ts の cleanInstall。kit/npm-install.mjs が使う）が、package.json の allowScripts で許した
// パッケージのインストール時のスクリプトだけを動かすことを、本物の npm で確かめる。一時的なディレクトリに、レジストリに無い
// ローカルのパッケージ（file:）を依存に持つプロジェクトを作るので、レジストリには問い合わせない
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { isRecord } from "../kit/config.ts";
import { cleanInstall, type Npm } from "../kit/npm.ts";

const VERSION = "1.0.0";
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

/** 入れ直した結果。problem は cleanInstall が返した止める理由、npm は渡した引数の順、output は npm の出力 */
type Result = { problem: string | null; npm: string[]; output: string; ran: (name: string) => boolean };

/**
 * names のパッケージ（postinstall で、自分のディレクトリに印のファイル ran を書く）を依存に持つプロジェクトを作り、
 * cleanInstall で入れ直す。allowScripts は package.json にそのまま書く
 */
function install(names: string[], allowScripts: Record<string, boolean>): Result {
  const dir = mkdtempSync(join(tmpdir(), "kit-npm-install-"));
  try {
    const dependencies = Object.fromEntries(names.map((name) => [name, `file:packages/${name}`]));
    const write = (path: string, value: unknown) =>
      writeFileSync(join(dir, path), typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
    for (const name of names) {
      mkdirSync(join(dir, "packages", name), { recursive: true });
      write(`packages/${name}/package.json`, {
        name,
        version: VERSION,
        scripts: { postinstall: "node postinstall.js" },
      });
      write(`packages/${name}/postinstall.js`, 'require("node:fs").writeFileSync("ran", "");\n');
    }
    const root = { name: "fixture", version: VERSION, dependencies };
    write("package.json", { ...root, private: true, allowScripts });
    const locked = names.map((name): [string, object] => [
      `node_modules/${name}`,
      { version: VERSION, resolved: `file:packages/${name}`, hasInstallScript: true },
    ]);
    write("package-lock.json", {
      ...root,
      lockfileVersion: 3,
      requires: true,
      packages: { "": root, ...Object.fromEntries(locked) },
    });
    // 呼び出し元の npm（npm run check など）の設定と、手元の利用者の設定（~/.npmrc）を引き継がない。file: のパッケージは、
    // レジストリのパッケージと同じく node_modules の中に写す（リンクにしない）
    const env = {
      ...inheritedEnv,
      npm_config_userconfig: join(dir, "user.npmrc"),
      npm_config_cache: join(dir, "cache"),
      npm_config_offline: "true",
      npm_config_install_links: "true",
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    };
    const calls: string[] = [];
    let output = "";
    const spawn = (args: string[]) => {
      const r = spawnSync("npm", args, { cwd: dir, env, encoding: "utf8", shell });
      output += `${r.stdout}${r.stderr}`;
      return r;
    };
    const problem = cleanInstall({
      run: (args) => {
        calls.push(args.join(" "));
        // 署名の確かめはレジストリに問い合わせるので、レジストリに無いパッケージだけのこのプロジェクトでは飛ばす
        return args[0] === "audit" || spawn(args).status === 0;
      },
      read: (args) => {
        const r = spawn(args);
        return r.status === 0 ? r.stdout : null;
      },
    });
    const ran = new Set(names.filter((name) => existsSync(join(dir, "node_modules", name, "ran"))));
    return { problem, npm: calls, output, ran: (name) => ran.has(name) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
