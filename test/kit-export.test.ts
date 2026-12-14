// 開発の仕組みをほかのプロジェクトへ書き出す（kit/export.mjs。判定は kit/export.ts、持ち出すファイルは kit/manifest.json）。
// 一時的なディレクトリへ書き出し、中核のファイルにこのリポジトリの固有名と道具（npm・wrangler・ミューテーションテストの道具）が
// 混ざっていないこと、書き出した先で文書の検査が動くこと、すでにあるファイルを上書きしないこと、既存の .claude/settings.json に
// 足りない規則だけを足すこと、--diff が違いを出すこと、--update が版を上げること（一時的な git リポジトリを元にする）を確かめる
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  addSettings,
  exportedFiles,
  formatKitVersion,
  issueTemplateProject,
  lineDiff,
  mergeSettings,
  missingSettings,
  parseKitVersion,
  parseManifest,
  repoFromUrl,
} from "../kit/export.ts";
import { securityReviewFiles } from "../kit/gate.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXPORT = join(ROOT, "kit/export.mjs");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const json = (path: string): unknown => JSON.parse(read(path));

/** このリポジトリの owner と名前（origin の URL から。gh を使わずに読む） */
const [owner = "", repo = ""] =
  /[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/
    .exec(execFileSync("git", ["remote", "get-url", "origin"], { cwd: ROOT, encoding: "utf8" }).trim())
    ?.slice(1) ?? [];
/** 中核に混ざってはいけない語（このリポジトリの名前と owner、このアプリの道具） */
const FORBIDDEN = [repo, owner, "wrangler", "npm "];
/** このリポジトリの名前が入ってよい、ただ 1 つの場所（コピー先の .kit-version の、元のリポジトリの記録の行） */
const SOURCE_RECORD = [`.kit-version:3: ${repo}`, `.kit-version:3: ${owner}`];

/** dir の下のファイル（/ でつないだ相対パス） */
const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => statSync(join(dir, f)).isFile());

/** words のどれかを含む行（ファイル:行: 語） */
const hits = (dir: string, words: string[]) =>
  filesIn(dir).flatMap((file) =>
    readFileSync(join(dir, file), "utf8")
      .split("\n")
      .flatMap((line, i) =>
        words.filter((w) => line.toLowerCase().includes(w.toLowerCase())).map((w) => `${file}:${i + 1}: ${w}`),
      ),
  );

const exportTo = (dest: string, ...args: string[]) =>
  spawnSync("node", [EXPORT, dest, ...args], { cwd: ROOT, encoding: "utf8" });

const withTemp = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "kit-export-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("固有名を読めている（origin の URL から owner と名前を取る）", () => {
  assert.ok(owner && repo, `owner=${owner} repo=${repo}`);
});

test("中核だけを書き出すと、どのファイルにもこのリポジトリの名前・owner・wrangler・npm が無い（.kit-version の元のリポジトリの記録だけは除く）", () => {
  withTemp((dest) => {
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(dest, "kit/verify.mjs")), "kit/ を写す");
    assert.ok(existsSync(join(dest, ".claude/skills/issue-run/SKILL.md")), "スキルを写す");
    assert.ok(existsSync(join(dest, "docs/dev-process.md")), "開発の進め方の文書を写す");
    assert.ok(!existsSync(join(dest, "kit/npm.ts")), "Node のプリセットのファイルは写さない");
    assert.deepEqual(hits(dest, FORBIDDEN), SOURCE_RECORD);
  });
});

test("中核のファイルには、ミューテーションテストの道具の名前が無い（対象とコマンドは kit.config.json、設定は Node のプリセット）", () => {
  const parsed = parseManifest(json("kit/manifest.json"));
  assert.ok("manifest" in parsed, JSON.stringify(parsed));
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  const core = exportedFiles(parsed.manifest, [], tracked);
  assert.ok(
    core.includes("kit/review-input.mjs") && core.includes(".claude/skills/pr-merge/SKILL.md"),
    "中核を選べている",
  );
  // 書き出した先ではなく git に載せた中身（index）を見る。変異を当てているあいだは、作業ツリーの kit/ のファイルを、道具が
  // 変異を埋め込んだ中身（道具の名前を含む）に書き換えるため
  const r = spawnSync("git", ["grep", "--cached", "-n", "-i", "-I", "-e", "stryker", "--", ...core], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(r.status, 1, `中核に道具の名前がある:\n${r.stdout}${r.stderr}`);
});

test("Node のプリセットを足して書き出しても、このリポジトリの名前・owner・wrangler は無い（.kit-version の元のリポジトリの記録だけは除く）", () => {
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "node");
    assert.equal(r.status, 0, r.stderr);
    for (const file of ["kit/npm.ts", "biome.json", ".github/workflows/ci.yml", "tsconfig.json", ".oxlintrc.json"]) {
      assert.ok(existsSync(join(dest, file)), `${file} を書く`);
    }
    assert.deepEqual(hits(dest, [repo, owner, "wrangler"]), SOURCE_RECORD);
  });
});

test("Node のプリセットで書き出した直後の JSON は、プリセットの整形（biome）のとおり（コピー先の検査が整形で止まらない）", () => {
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "node");
    assert.equal(r.status, 0, r.stderr);
    const biome = join(ROOT, "node_modules/@biomejs/biome/bin/biome");
    for (const file of ["kit.config.json", "tsconfig.json", ".oxlintrc.json", ".claude/settings.json"]) {
      const text = readFileSync(join(dest, file), "utf8");
      // プリセットの biome.json はこのリポジトリのものと同じなので、ここで整形した結果と比べる
      const formatted = spawnSync("node", [biome, "format", `--stdin-file-path=${file}`], {
        cwd: ROOT,
        input: text,
        encoding: "utf8",
      });
      assert.equal(formatted.status, 0, formatted.stderr);
      assert.equal(text, formatted.stdout, `${file} が整形のとおり`);
    }
  });
});

test("Node のプリセットで書き出した先では、Node の組み込みのモジュール（node:test など）を読むテストが型検査を通る", () => {
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "node");
    assert.equal(r.status, 0, r.stderr);
    // 依存はこのリポジトリのもの（@types/node と typescript）を借りる
    symlinkSync(join(ROOT, "node_modules"), join(dest, "node_modules"), "junction");
    mkdirSync(join(dest, "test"));
    writeFileSync(
      join(dest, "test/a.test.ts"),
      'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("a", () => assert.equal(1, 1));\n',
    );
    // 書き出した tsconfig.json の設定のまま、型を検査するのはテストのファイルだけにする（変異を当てているあいだは、書き出す
    // kit/ の .ts が、道具が変異を埋め込んだ中身になり、それ自体は型検査を通らないため）
    writeFileSync(join(dest, "test/tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json", include: ["."] }));
    const tsc = spawnSync(
      "node",
      [join(ROOT, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", join(dest, "test")],
      {
        encoding: "utf8",
      },
    );
    assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
  });
});

test(".claude/settings.json は、kit/settings.core.json の規則をすべて含む（書き出した先のものも）", () => {
  const core = json("kit/settings.core.json");
  // このリポジトリは Node のプリセットを使うので、その規則（依存の追加・更新の承認）も含む
  assert.deepEqual(
    missingSettings(mergeSettings([core, json("kit/node/settings.json")]), json(".claude/settings.json")),
    [],
  );
  withTemp((dest) => {
    exportTo(dest);
    assert.deepEqual(missingSettings(core, JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"))), []);
  });
});

test("Node のプリセットを選ぶと、.claude/settings.json に依存の追加・更新の承認（ask）の規則も入る", () => {
  withTemp((dest) => {
    exportTo(dest, "--preset", "node");
    const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
    assert.deepEqual(missingSettings(json("kit/settings.core.json"), settings), []);
    for (const rule of ["Bash(npm install*)", "Edit(/package.json)", "Edit(/package-lock.json)"]) {
      assert.ok(!missingSettings({ permissions: { ask: [rule] } }, settings).length, `${rule} を ask に入れる`);
    }
  });
});

test("書き出した .claude/settings.json は、振り返りの時期の確かめ（--review-due）を許可の確認なしで動かす", () => {
  withTemp((dest) => {
    exportTo(dest);
    const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
    const rule = { permissions: { allow: ["Bash(node kit/project.mjs --review-due)"] } };
    assert.deepEqual(missingSettings(rule, settings), []);
  });
});

/** 権限の規則（Bash(…)。* は何文字でも）が、コマンドに当たるか */
const matchesRule = (rule: string, command: string) => {
  const pattern = /^Bash\((.*)\)$/.exec(rule)?.[1];
  if (pattern === undefined) return false;
  return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`).test(command);
};
/** value（JSON のオブジェクト）の key の値 */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? new Map<string, unknown>(Object.entries(value)).get(key) : undefined;
/** 書き出した dest の .claude/settings.json の permissions の kind（allow・deny など）の一覧 */
const permissionsOf = (dest: string, kind: string): string[] => {
  const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
  const list = field(field(settings, "permissions"), kind);
  const items: unknown[] = Array.isArray(list) ? list : [];
  return items.filter((r): r is string => typeof r === "string");
};

test("書き出した .claude/settings.json は、Issue からマージまでの流れのコマンドを許可の確認なしで動かす（#145 の受け入れの記録から）", () => {
  const flow = [
    "git add src/a.ts test/a.test.ts",
    "git commit -q -F -",
    "gh issue comment 1 --body x",
    "gh pr checkout 2",
    "gh pr list --state merged --limit 30",
    "gh issue list",
    "node kit/deploy-pending.mjs",
    "node kit/metrics.mjs",
  ];
  const node = ["npm run check", "npm run format", "node --test test/a.test.ts"];
  withTemp((dest) => {
    exportTo(dest);
    const allow = permissionsOf(dest, "allow");
    for (const command of flow)
      assert.ok(
        allow.some((r) => matchesRule(r, command)),
        `${command} を許す`,
      );
    for (const command of node)
      assert.ok(!allow.some((r) => matchesRule(r, command)), `中核だけなら ${command} は許さない`);
  });
  withTemp((dest) => {
    exportTo(dest, "--preset", "node");
    const allow = permissionsOf(dest, "allow");
    for (const command of [...flow, ...node])
      assert.ok(
        allow.some((r) => matchesRule(r, command)),
        `${command} を許す`,
      );
  });
});

test("git commit * を許しても、確かめを飛ばすコミット（-n・--no-verify）は deny に当たる（Claude Code は deny を allow より先に見る）", () => {
  withTemp((dest) => {
    exportTo(dest);
    const allow = permissionsOf(dest, "allow");
    const deny = permissionsOf(dest, "deny");
    for (const command of [
      "git commit -n -m x",
      "git commit -q -n -F -",
      "git commit --no-verify -m x",
      "git commit -q -F - --no-verify",
    ]) {
      assert.ok(
        allow.some((r) => matchesRule(r, command)),
        `${command} は git commit * にも当たる`,
      );
      assert.ok(
        deny.some((r) => matchesRule(r, command)),
        `${command} は deny に当たる`,
      );
    }
    assert.ok(!deny.some((r) => matchesRule(r, "git commit -q -F -")), "ふつうのコミットは止めない");
  });
});

test("コピー先に .claude/settings.json があれば、既存の規則を残し、中核の規則のうち足りないものだけを足す", () => {
  withTemp((dest) => {
    const own = {
      model: "own",
      enabledPlugins: { "code-review@claude-plugins-official": true },
      permissions: {
        allow: ["Bash(ls)", "Bash(node kit/verify.mjs)"],
        deny: ["Bash(rm *)"],
        defaultMode: "acceptEdits",
      },
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node own.mjs" }] }] },
    };
    mkdirSync(join(dest, ".claude"));
    writeFileSync(join(dest, ".claude/settings.json"), JSON.stringify(own));
    // 持ち主だけが読める設定は、足した後もそのまま（Windows はアクセス権の形が違うので、ほかの OS で確かめる）
    chmodSync(join(dest, ".claude/settings.json"), 0o600);
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    if (platform() !== "win32") assert.equal(statSync(join(dest, ".claude/settings.json")).mode & 0o777, 0o600);
    const text = readFileSync(join(dest, ".claude/settings.json"), "utf8");
    const settings: unknown = JSON.parse(text);
    assert.deepEqual(missingSettings(own, settings), [], "既存の規則を残す");
    assert.partialDeepStrictEqual(settings, {
      model: "own",
      permissions: { defaultMode: "acceptEdits" },
      enabledPlugins: { "code-review@claude-plugins-official": true },
    });
    // 足りないのは、既存の値と違うので変えなかったプラグインの設定だけ
    assert.deepEqual(missingSettings(json("kit/settings.core.json"), settings), [
      "enabledPlugins.code-review@claude-plugins-official: false",
    ]);
    assert.equal(text.split('"Bash(node kit/verify.mjs)"').length, 2, "すでにある規則は重ねない");
    assert.match(r.stdout, /足しました[^\n]*\n(?:.*\n)*?\s+permissions\.deny: Bash\(\*--no-verify\*\)/);
    assert.match(
      r.stdout,
      /hooks\.PreToolUse（Bash）: node "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/merge-gate\.mjs"/,
    );
  });
});

/** base の下の file に text を書く（ディレクトリが無ければ作る） */
const write = (base: string, file: string, text: string) => {
  mkdirSync(join(base, file, ".."), { recursive: true });
  writeFileSync(join(base, file), text);
};

/** dir の下に、書き出しのスクリプトと manifest を持つ元の git リポジトリ（src）を作る。版は commit で重ねる */
const kitSource = (dir: string, manifest: unknown) => {
  const src = join(dir, "src");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
      { cwd: src, encoding: "utf8" },
    ).trim();
  mkdirSync(join(src, "kit"), { recursive: true });
  for (const file of ["kit/export.mjs", "kit/export.ts", "kit/config.ts"])
    copyFileSync(join(ROOT, file), join(src, file));
  write(src, "kit/manifest.json", JSON.stringify(manifest));
  write(src, "kit/settings.core.json", JSON.stringify({ permissions: { allow: ["Bash(a)"] } }));
  git("init", "-q");
  /** 今の中身を 1 つの版としてコミットし、そのコミットを返す */
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  /** src のスクリプトで、to へ書き出す */
  const runAt = (to: string, ...args: string[]) =>
    spawnSync("node", [join(src, "kit/export.mjs"), to, ...args], { cwd: dir, encoding: "utf8" });
  return { src, commit, runAt };
};

test("--update は、手元で変えていないファイルを今の版にし、変えたものは違いを出して残し、増えたものを写し、無くなったものを挙げる", () => {
  withTemp((dir) => {
    const dest = join(dir, "dest");
    const destText = (file: string) => readFileSync(join(dest, file), "utf8");
    // プリセットを選ばずに書き出す既存のプロジェクト。プリセットのパスに自前のファイルを持つ（.nvmrc は元と同じ中身）
    const own = join(dir, "own");
    const ownFiles = { ".nvmrc": "26\n", "biome.json": "{}\n", ".github/workflows/ci.yml": "name: 自前\n" };
    for (const [file, text] of Object.entries(ownFiles)) write(own, file, text);
    // 書き出したときのプリセットの記録が無い（古い形の .kit-version の）コピー先
    const old = join(dir, "old");
    mkdirSync(old);
    // 元: 書き出しのスクリプトと、中核が kit/・docs/・Issue のテンプレート、プリセット p が preset/・.nvmrc・biome.json・
    // ci.yml、プリセット q が other/ の git リポジトリ
    mkdirSync(dest);
    const { src, commit, runAt } = kitSource(dir, {
      core: { files: ["kit/", "docs/", ".github/ISSUE_TEMPLATE/"], settings: "kit/settings.core.json", create: {} },
      presets: {
        p: {
          description: "p",
          files: ["preset/", ".npmrc", ".nvmrc", "biome.json", ".github/workflows/ci.yml"],
          create: {},
        },
        q: { description: "q", files: ["other/"], create: {} },
      },
    });
    const run = (...args: string[]) => runAt(dest, ...args);
    for (const file of ["docs/same.md", "docs/local.md", "docs/removed.md", "preset/a.md", "other/b.md"])
      write(src, file, "1\n");
    write(src, ".nvmrc", "26\n");
    write(src, ".npmrc", "registry=https://registry.example/\n");
    write(src, "biome.json", '{ "kit": 1 }\n');
    write(src, ".github/workflows/ci.yml", "name: kit\n");
    // 前の版の中身を git から読むときの既定の上限（1 MiB）より大きいファイル
    const big = (text: string) => text.repeat(600_000);
    for (const file of ["docs/big.md", "docs/big-local.md"]) write(src, file, big("1\n"));
    write(src, ".github/ISSUE_TEMPLATE/task.yml", 'name: 1\nprojects: ["me/2"]\n');
    const head1 = commit("1");
    assert.equal(run("--update", "--preset", "p").status, 1, ".kit-version が無いコピー先では止まる");
    assert.equal(run("--preset", "p").status, 0);
    assert.equal(destText(".kit-version"), `${head1}\npresets: p\n`, "選んだプリセットを記録する");
    assert.equal(runAt(own).status, 0);
    const ownVersion = readFileSync(join(own, ".kit-version"), "utf8");
    assert.equal(ownVersion, `${head1}\npresets:\n`, "プリセットを使わないことも記録する");
    assert.equal(runAt(old).status, 0);
    writeFileSync(join(old, ".kit-version"), `${head1}\n`);
    write(dest, "docs/local.md", "1\n手元\n");
    write(dest, "docs/big-local.md", `${big("1\n")}手元\n`);
    // コピー先で .npmrc に認証のトークンを足した（秘密の値）
    const npmrc = "registry=https://registry.example/\n//registry.example/:_authToken=SECRET-TOKEN\n";
    write(dest, ".npmrc", npmrc);
    // 書き出した後で Project を埋めても、Issue のテンプレートは手元で変えたものとして扱わない
    write(dest, "kit.config.json", JSON.stringify({ project: { owner: "you", number: 5 } }));
    // 元の版を上げる
    for (const file of ["docs/same.md", "docs/local.md", "docs/added.md", "preset/a.md", "other/b.md"])
      write(src, file, "2\n");
    for (const file of ["docs/big.md", "docs/big-local.md"]) write(src, file, big("2\n"));
    write(src, ".nvmrc", "27\n");
    write(src, ".github/ISSUE_TEMPLATE/task.yml", 'name: 2\nprojects: ["me/2"]\n');
    rmSync(join(src, "docs/removed.md"));
    write(src, "kit/settings.core.json", JSON.stringify({ permissions: { allow: ["Bash(a)", "Bash(b)"] } }));
    const head2 = commit("2");

    // 記録と違うプリセットを渡したら、何も変えずに止まる
    const first = destText(".kit-version");
    for (const args of [["--preset", "q"], ["--preset", "p", "--preset", "q"], ["--no-preset"]]) {
      const wrong = run("--update", ...args);
      assert.equal(wrong.status, 1, args.join(" "));
      assert.match(wrong.stderr, /記録したプリセット（p）/, args.join(" "));
    }
    assert.equal(destText(".kit-version"), first, "止まったときは .kit-version を変えない");
    assert.equal(destText("docs/same.md"), "1\n", "止まったときはファイルを変えない");

    // プリセットを使わないと記録したコピー先は、プリセットのパスの自前のファイル（元と同じ中身でも）に触れず、止まらない
    const ownUpdate = runAt(own, "--update");
    assert.equal(ownUpdate.status, 0, ownUpdate.stdout + ownUpdate.stderr);
    for (const [file, text] of Object.entries(ownFiles)) {
      assert.equal(readFileSync(join(own, file), "utf8"), text, `自前の ${file} は変えない`);
    }
    assert.equal(readFileSync(join(own, "docs/same.md"), "utf8"), "2\n", "中核のファイルは今の版にする");
    assert.equal(readFileSync(join(own, ".kit-version"), "utf8"), `${head2}\npresets:\n`);

    // 記録の無い古いコピー先は、--preset か --no-preset を求めて止まる。付ければ、それを記録する
    const unrecorded = runAt(old, "--update");
    assert.equal(unrecorded.status, 1, unrecorded.stdout);
    assert.match(unrecorded.stderr, /記録がありません[^\n]*--preset[^\n]*--no-preset/);
    assert.equal(readFileSync(join(old, ".kit-version"), "utf8"), `${head1}\n`, "止まったときは変えない");
    const declared = runAt(old, "--update", "--no-preset");
    assert.equal(declared.status, 0, declared.stdout + declared.stderr);
    assert.equal(readFileSync(join(old, ".kit-version"), "utf8"), `${head2}\npresets:\n`);
    // 記録したプリセットも、元のリポジトリの manifest のプリセットの名前でなければ止まる（オブジェクトが継承する名前も）
    writeFileSync(join(old, ".kit-version"), `${head2}\npresets: constructor\n`);
    const inherited = runAt(old, "--update");
    assert.equal(inherited.status, 1, inherited.stdout);
    assert.match(inherited.stderr, /プリセット constructor はありません/);

    // 記録したプリセットで上げる（--preset を付けなくてよい）
    const r = run("--update");
    assert.equal(r.status, 1, "手元で変えたファイルがあれば 1 で終える");
    assert.equal(destText("docs/same.md"), "2\n", "手元で変えていないファイルは今の版で上書きする");
    assert.equal(destText("preset/a.md"), "2\n", "記録したプリセットのファイルも今の版にする");
    assert.equal(destText(".nvmrc"), "27\n");
    assert.ok(!existsSync(join(dest, "other/b.md")), "記録に無いプリセットのファイルは写さない");
    assert.equal(destText("docs/big.md"), big("2\n"), "大きなファイルも、手元で変えていなければ今の版にする");
    // 大きなファイルを手元で変えていたら、違いは出さずに知らせる（違いを求めるのに時間が掛かりすぎるので）
    // 秘密の値を含みうるファイル（.npmrc）は、手元で変えていても違いを出さない
    assert.doesNotMatch(r.stdout, /SECRET-TOKEN/);
    assert.match(r.stdout, /手元で変えたファイル: \.npmrc\n\s+秘密の値/);
    assert.equal(destText(".npmrc"), npmrc, "手元で変えた .npmrc は上書きしない");
    assert.match(r.stdout, /docs\/big-local\.md: [^\n]*\n\s+行が多いので、違いは出しません/);
    assert.equal(destText("docs/big-local.md"), `${big("1\n")}手元\n`);
    assert.equal(destText(".github/ISSUE_TEMPLATE/task.yml"), 'name: 2\nprojects: ["you/5"]\n');
    assert.equal(destText("docs/local.md"), "1\n手元\n", "手元で変えたファイルは上書きしない");
    // .kit-version の版からの手元の違いと、今の版からの違い
    assert.match(
      r.stdout,
      /docs\/local\.md[^\n]*\n(?:.*\n)*? 1\n\+手元\n(?:.*\n)*?docs\/local\.md[^\n]*\n(?:.*\n)*?-手元\n\+2\n/,
    );
    assert.equal(destText("docs/added.md"), "2\n", "今の版で増えたファイルを写す");
    assert.equal(destText("docs/removed.md"), "1\n", "今の版で無くなったファイルは消さない");
    assert.match(r.stdout, /無くなった[^\n]*\n(?:.*\n)*?\s+docs\/removed\.md/);
    assert.equal(destText(".kit-version"), `${head2}\npresets: p\n`, ".kit-version を今のコミットにする");
    assert.deepEqual(
      missingSettings({ permissions: { allow: ["Bash(b)"] } }, JSON.parse(destText(".claude/settings.json"))),
      [],
    );

    // 手元の変更を片付ければ、次の --update は 0 で終える。Project を変えても、Issue のテンプレートは手元で変えたものとして
    // 扱わず、今の Project を入れ直す
    write(dest, "docs/local.md", "2\n");
    write(dest, "docs/big-local.md", big("2\n"));
    write(dest, ".npmrc", "registry=https://registry.example/\n");
    write(dest, "kit.config.json", JSON.stringify({ project: { owner: "you", number: 6 } }));
    // 記録と同じ --preset を付けてもよい
    const again = run("--update", "--preset", "p");
    assert.equal(again.status, 0, again.stdout);
    assert.equal(destText(".github/ISSUE_TEMPLATE/task.yml"), 'name: 2\nprojects: ["you/6"]\n');

    // 書けなかったファイル（リンクをたどるとコピー先の外）があれば、ほかのファイルは今の版にし、1 で終える
    mkdirSync(join(dir, "outside"));
    symlinkSync(join(dir, "outside"), join(dest, "docs/out"), "junction");
    write(src, "docs/out/x.md", "3\n");
    write(src, "docs/same.md", "3\n");
    // コピー先で Issue のテンプレートの projects に Project を足した（書き出しが書く 1 つの形でない）のは、手元の変更として残す
    const projects = 'name: 2\nprojects: ["you/6", "you/7"]\n';
    write(dest, ".github/ISSUE_TEMPLATE/task.yml", projects);
    write(src, ".github/ISSUE_TEMPLATE/task.yml", 'name: 3\nprojects: ["me/2"]\n');
    const head3 = commit("3");
    const blocked = run("--update");
    assert.equal(blocked.status, 1, blocked.stdout);
    assert.match(blocked.stdout, /コピー先の外[^\n]*\n(?:.*\n)*?\s+docs\/out\/x\.md/);
    assert.deepEqual(readdirSync(join(dir, "outside")), [], "リンクの先には書かない");
    assert.equal(destText("docs/same.md"), "3\n", "ほかのファイルは今の版にする");
    assert.equal(
      destText(".kit-version"),
      `${head3}\npresets: p\nunwritten: ${head2} docs/out/x.md\n`,
      "書けなかったファイルを、その前の版といっしょに記録する",
    );
    assert.equal(destText(".github/ISSUE_TEMPLATE/task.yml"), projects, "projects を変えたテンプレートは上書きしない");
    assert.match(blocked.stdout, /手元で変えたファイル: \.github\/ISSUE_TEMPLATE\/task\.yml/);
  });
});

test("--update で書けなかったファイルが残ったまま元が次の版に進んでも、手元で変えていないファイルは今の版にし、書けるようになったら写し直す", () => {
  withTemp((dir) => {
    const dest = join(dir, "dest");
    const outside = join(dir, "outside");
    const destText = (file: string) => readFileSync(join(dest, file), "utf8");
    const { src, commit, runAt } = kitSource(dir, {
      core: { files: ["kit/", "docs/"], settings: "kit/settings.core.json", create: {} },
      presets: {},
    });
    const docs = ["docs/a.md", "docs/edited.md", "docs/linked/b.md", "docs/linked/gone.md"];
    const release = (text: string, files = docs) => {
      for (const file of files) write(src, file, text);
      return commit(text);
    };
    const head1 = release("1\n");
    mkdirSync(dest);
    assert.equal(runAt(dest).status, 0);
    // docs/linked を、同じ中身のままコピー先の外へのリンクにする（その下のファイルは書けない）
    renameSync(join(dest, "docs/linked"), outside);
    symlinkSync(outside, join(dest, "docs/linked"), "junction");

    release("2\n");
    const second = runAt(dest, "--update");
    assert.equal(second.status, 1, second.stdout);
    assert.equal(destText("docs/a.md"), "2\n");
    assert.match(second.stdout, /コピー先の外[^\n]*\n\s+docs\/linked\/b\.md\n\s+docs\/linked\/gone\.md\n/);

    // 書けないまま次の版へ。前の --update で今の版にしたファイルを、手元で変えたものとして扱わない
    write(dest, "docs/edited.md", "2\n手元\n");
    rmSync(join(src, "docs/linked/gone.md"));
    const head3 = release("3\n", ["docs/a.md", "docs/edited.md", "docs/linked/b.md"]);
    const third = runAt(dest, "--update");
    assert.equal(third.status, 1, third.stdout);
    assert.equal(destText("docs/a.md"), "3\n", "手元で変えていないファイルは今の版にする");
    assert.deepEqual(third.stdout.match(/手元で変えたファイル: .*/g), ["手元で変えたファイル: docs/edited.md"]);
    assert.equal(destText("docs/edited.md"), "2\n手元\n", "その間に手元で変えたファイルは上書きしない");
    assert.match(third.stdout, /\n 2\n\+手元\n/, "手元の違いは、前の --update で今の版にした中身から出す");
    assert.match(
      third.stdout,
      /無くなった[^\n]*\n\s+docs\/linked\/gone\.md\n/,
      "書けないまま無くなったファイルも挙げる",
    );
    assert.equal(destText(".kit-version"), `${head3}\npresets:\nunwritten: ${head1} docs/linked/b.md\n`);
    assert.equal(readFileSync(join(outside, "b.md"), "utf8"), "1\n", "リンクの先には書かない");

    // 書けるようにすれば、次の --update で写し直し、記録を消して 0 で終える
    rmSync(join(dest, "docs/linked"), { recursive: true });
    renameSync(outside, join(dest, "docs/linked"));
    write(dest, "docs/edited.md", "3\n");
    const fixed = runAt(dest, "--update");
    assert.equal(fixed.status, 0, fixed.stdout);
    assert.equal(destText("docs/linked/b.md"), "3\n", "書けなかったファイルを今の版にする");
    assert.equal(destText(".kit-version"), `${head3}\npresets:\n`);
  });
});

test("--update が途中で止まったまま元が次の版に進んでも、手元で変えていないファイルは今の版にし、無くなったファイルを挙げる", () => {
  withTemp((dir) => {
    const dest = join(dir, "dest");
    const destText = (file: string) => readFileSync(join(dest, file), "utf8");
    const { src, commit, runAt } = kitSource(dir, {
      core: { files: ["docs/"], settings: "kit/settings.core.json", create: {} },
      presets: {},
    });
    const release = (text: string, files: string[]) => {
      for (const file of files) write(src, file, text);
      return commit(text);
    };
    // アクセス権で読み書きを断てるのは、ふつうの利用者だけ（Windows では uid が -1。root（0）は、断っても読み書きできる）
    const canDeny = userInfo().uid > 0;
    const denied = (path: string, mode: number, fn: () => void) => {
      const original = statSync(path).mode;
      chmodSync(path, mode);
      try {
        fn();
      } finally {
        chmodSync(path, original);
      }
    };
    const head1 = release("1\n", ["docs/a.md", "docs/gone.md", "docs/z.md"]);
    mkdirSync(dest);
    assert.equal(runAt(dest).status, 0);
    const first = destText(".kit-version");
    rmSync(join(src, "docs/gone.md"));
    const head2 = release("2\n", ["docs/a.md", "docs/z.md"]);

    // .kit-version を書けなければ（コピー先の直下にだけ書けない）、何も変えずに止まる
    if (canDeny) {
      denied(dest, 0o555, () => {
        const r = runAt(dest, "--update");
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stderr, /\.kit-version を書けない/);
      });
      assert.equal(destText("docs/a.md"), "1\n");
      assert.equal(destText(".kit-version"), first);
    }

    // a を書いた後、z を読めずに落ちた。書き始める前に、どのファイルも前の版のままかもしれないと記録してある
    const interrupted = `${head2}\npresets:\n${["a", "gone", "z"].map((f) => `unwritten: ${head1} docs/${f}.md\n`).join("")}`;
    if (canDeny) {
      denied(join(dest, "docs/z.md"), 0o000, () => assert.notEqual(runAt(dest, "--update").status, 0));
      assert.equal(destText(".kit-version"), interrupted);
      assert.equal(destText("docs/a.md"), "2\n");
    } else {
      write(dest, ".kit-version", interrupted);
      write(dest, "docs/a.md", "2\n");
    }

    const head3 = release("3\n", ["docs/a.md", "docs/z.md"]);
    const resumed = runAt(dest, "--update");
    assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
    assert.equal(destText("docs/a.md"), "3\n", "止まる前に書いたファイル");
    assert.equal(destText("docs/z.md"), "3\n", "まだ書いていなかったファイル");
    assert.match(resumed.stdout, /無くなった[^\n]*\n\s+docs\/gone\.md\n/);
    assert.equal(destText(".kit-version"), `${head3}\npresets:\n`);

    // 途中で止まった（a は書いた後、z はまだ）後に、置き換えられない（docs/ に書けない）--update が続いても、それぞれの中身の
    // 版を記録し、次の版で写し直す
    if (canDeny) {
      const head4 = release("4\n", ["docs/a.md", "docs/z.md"]);
      denied(join(dest, "docs/z.md"), 0o000, () => assert.notEqual(runAt(dest, "--update").status, 0));
      const head5 = release("5\n", ["docs/a.md", "docs/z.md"]);
      denied(join(dest, "docs"), 0o555, () => {
        const r = runAt(dest, "--update");
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stdout, /書けなかったファイル:\n\s+docs\/a\.md\n\s+docs\/z\.md\n/);
      });
      assert.equal(
        destText(".kit-version"),
        `${head5}\npresets:\nunwritten: ${head4} docs/a.md\nunwritten: ${head3} docs/z.md\n`,
      );
      release("6\n", ["docs/a.md", "docs/z.md"]);
      const last = runAt(dest, "--update");
      assert.equal(last.status, 0, last.stdout);
      assert.deepEqual([destText("docs/a.md"), destText("docs/z.md")], ["6\n", "6\n"]);
    }
  });
});

test("コピー先の .claude/settings.json がシンボリックリンクなら、触らずに知らせる。ふつうの書き出しは 0、--update は 0 以外で終える", () => {
  withTemp((dir) => {
    const dest = join(dir, "dest");
    const shared = join(dir, "shared");
    mkdirSync(join(dest, ".claude"), { recursive: true });
    mkdirSync(shared);
    // Windows でも管理者の権限なしに作れるように、リンクは junction にする（ほかの OS では無視される）
    symlinkSync(shared, join(dest, ".claude/settings.json"), "junction");
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /\.claude\/settings\.json はシンボリックリンク/);
    // --update では、規則が足りないまま上げ終わったように見えないように、足していない規則を挙げて 0 以外で終える
    const updated = exportTo(dest, "--update");
    assert.equal(updated.status, 1, updated.stdout + updated.stderr);
    assert.match(
      updated.stdout,
      /\.claude\/settings\.json はシンボリックリンク[^\n]*\n(?:.*\n)*?\s+permissions\.deny: Bash\(\*--no-verify\*\)\n/,
    );
    assert.deepEqual(readdirSync(shared), [], "リンクの先に書かない");

    // リンクの先に規則が揃っていれば、足すものは無いので 0 で終える（Windows では、ファイルへのリンクを作るのに管理者の権限が
    // 要るので、ほかの OS で確かめる）
    if (platform() !== "win32") {
      const path = join(dest, ".claude/settings.json");
      rmSync(path);
      assert.equal(exportTo(dest, "--update").status, 0, "無ければ書く");
      renameSync(path, join(dir, "shared.json"));
      symlinkSync(join(dir, "shared.json"), path);
      const complete = exportTo(dest, "--update");
      assert.equal(complete.status, 0, complete.stdout + complete.stderr);
      assert.doesNotMatch(complete.stdout, /規則を足していません/);
    }
  });
});

test("既存の設定には、足りない規則だけを足す（既存の値と形の違う値は残し、フックは同じイベントと matcher のまとまりに、重ねずに足す）", () => {
  const gate = { type: "command", command: "node gate.mjs" };
  const own = { type: "command", command: "node own.mjs" };
  const stop = { type: "command", command: "node stop.mjs" };
  // command の無いフック（prompt の形）は、中身で比べる
  const askA = { type: "prompt", prompt: "a" };
  const askB = { type: "prompt", prompt: "b" };
  const core = {
    enabledPlugins: { "p@m": false, "q@m": false },
    permissions: { allow: ["Bash(a)", "Bash(b)"], ask: ["Bash(d)"], deny: ["Bash(c)"], defaultMode: "plan" },
    hooks: {
      // 形の違うまとまり（hooks が無い）は足さない
      PreToolUse: [{ matcher: "Bash", hooks: [gate] }, { matcher: "Bash" }],
      Stop: [{ hooks: [stop, askA, askB] }],
      PostToolUse: [{ hooks: [stop] }],
      Notification: [{ hooks: [own] }],
    },
  };
  const settings = {
    enabledPlugins: { "p@m": true },
    permissions: { allow: ["Bash(b)", "Bash(own)"], deny: "一覧でない値", defaultMode: "acceptEdits" },
    hooks: {
      // 同じコマンドが別の matcher のまとまりにあっても、Bash のまとまりには足す
      PreToolUse: [{ matcher: "Edit", hooks: [gate] }, { matcher: "Bash", hooks: [own] }, "形の違うまとまり"],
      // すでにあるフックは重ねない
      Stop: [{ hooks: [own, stop, askA] }],
      PostToolUse: "形の違う値",
    },
  };
  const before = structuredClone(settings);
  const merged = addSettings(settings, core);
  assert.deepEqual(merged, {
    enabledPlugins: { "p@m": true, "q@m": false },
    // 一覧でない既存の値は変えない
    permissions: {
      allow: ["Bash(b)", "Bash(own)", "Bash(a)"],
      ask: ["Bash(d)"],
      deny: "一覧でない値",
      defaultMode: "acceptEdits",
    },
    hooks: {
      PreToolUse: [{ matcher: "Edit", hooks: [gate] }, { matcher: "Bash", hooks: [own, gate] }, "形の違うまとまり"],
      Stop: [{ hooks: [own, stop, askA, askB] }],
      PostToolUse: "形の違う値",
      Notification: [{ hooks: [own] }],
    },
  });
  assert.deepEqual(settings, before, "渡した設定は変えない");
  // 足せなかった規則は、足りない規則として残る（書き出しが「既存の値と違うので変えなかった規則」として出す）
  assert.deepEqual(missingSettings(core, merged), [
    "enabledPlugins.p@m: false",
    "permissions.deny: Bash(c)",
    "hooks.PostToolUse: node stop.mjs",
  ]);
  // 欄そのものが形の違う値なら、その欄は変えない
  assert.deepEqual(addSettings({ enabledPlugins: [], permissions: "x", hooks: 1 }, core), {
    enabledPlugins: [],
    permissions: "x",
    hooks: 1,
  });
  // 中核に無い種類の欄は作らない
  assert.deepEqual(addSettings({ model: "x" }, { permissions: { allow: ["Bash(a)"] } }), {
    model: "x",
    permissions: { allow: ["Bash(a)"] },
  });
  assert.deepEqual(addSettings({}, { enabledPlugins: { "p@m": false } }), { enabledPlugins: { "p@m": false } });
});

test("権限とフックの規則は、重ならないように足し合わせる", () => {
  assert.deepEqual(
    mergeSettings([
      { enabledPlugins: { a: false }, permissions: { deny: ["x"] }, hooks: { Stop: [{ hooks: [] }] } },
      { permissions: { deny: ["x", "y"], ask: ["z"] }, hooks: { Stop: [{ matcher: "m", hooks: [] }] } },
    ]),
    {
      enabledPlugins: { a: false },
      permissions: { deny: ["x", "y"], ask: ["z"] },
      hooks: { Stop: [{ hooks: [] }, { matcher: "m", hooks: [] }] },
    },
  );
});

test("コピー先のシンボリックリンクの先（コピー先の外）には書かず、知らせて止まる", () => {
  withTemp((dir) => {
    const dest = join(dir, "dest");
    const outside = join(dir, "outside");
    mkdirSync(dest);
    mkdirSync(outside);
    // Windows でも管理者の権限なしに作れるように、ディレクトリのリンクは junction にする（ほかの OS では無視される）
    symlinkSync(outside, join(dest, "kit"), "junction");
    const r = exportTo(dest);
    assert.equal(r.status, 1, r.stdout);
    assert.deepEqual(readdirSync(outside), [], "リンクの先に書かない");
    assert.match(r.stdout, /コピー先の外[^\n]*\n(?:.*\n)*?\s+kit\/verify\.mjs/);
    assert.ok(existsSync(join(dest, ".githooks/pre-push")), "ほかのファイルは書く");
  });
});

test("コピー先の Project の owner が GitHub の名前の形でなければ、Issue のテンプレートに入れない", () => {
  withTemp((dest) => {
    writeFileSync(join(dest, "kit.config.json"), JSON.stringify({ project: { owner: 'x"]\nbody: [', number: 2 } }));
    exportTo(dest);
    const text = readFileSync(join(dest, ".github/ISSUE_TEMPLATE/task.yml"), "utf8");
    assert.doesNotMatch(text, /^projects:/m);
    assert.doesNotMatch(text, /x"\]/);
  });
});

test("足りない規則（permissions・フック・プラグイン）を挙げる", () => {
  const core = {
    enabledPlugins: { "p@m": false },
    permissions: { deny: ["Bash(a)", "Bash(b)"], allow: ["Bash(c)"] },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "node stop.mjs" }] }] },
  };
  assert.deepEqual(
    missingSettings(core, {
      enabledPlugins: { "p@m": true },
      permissions: { deny: ["Bash(a)"], allow: ["Bash(c)", "Bash(d)"] },
      hooks: { Stop: [{ matcher: "x", hooks: [{ type: "command", command: "node stop.mjs" }] }] },
    }),
    ["enabledPlugins.p@m: false", "permissions.deny: Bash(b)", "hooks.Stop: node stop.mjs"],
  );
  assert.deepEqual(missingSettings(core, core), []);
  assert.equal(missingSettings(core, null).length, 5, "設定の形でなければ、すべて足りない");
});

test("kit.config.json のひな形と .kit-version（写した元のコミット、選んだプリセット、元のリポジトリ）を書く", () => {
  withTemp((dest) => {
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    assert.match(
      readFileSync(join(dest, ".kit-version"), "utf8"),
      new RegExp(`^${head}(?:-dirty)?\\npresets:\\nsource: ${owner}/${repo}\\n$`),
    );
    const config: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.ok(typeof config === "object" && config !== null && "project" in config, "ひな形を書く");
    assert.match(r.stdout, /kit\.config\.json の埋める項目: .*project\.owner/);
  });
});

test("コピー先にすでにあるファイルは、上書きせずに知らせる", () => {
  withTemp((dest) => {
    mkdirSync(join(dest, "kit"), { recursive: true });
    writeFileSync(join(dest, "kit/verify.mjs"), "// コピー先で直したもの\n");
    writeFileSync(join(dest, "kit.config.json"), "{}\n");
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dest, "kit/verify.mjs"), "utf8"), "// コピー先で直したもの\n");
    assert.equal(readFileSync(join(dest, "kit.config.json"), "utf8"), "{}\n");
    assert.match(r.stdout, /上書きしなかった[^\n]*\n(?:.*\n)*?\s+kit\/verify\.mjs/);
    assert.match(r.stdout, /\s+kit\.config\.json/);
    assert.equal(exportTo(join(dest, "無い")).status, 1, "コピー先が無ければ止まる");
    assert.equal(exportTo(dest, "--preset", "無い").status, 1, "無いプリセットは止まる");
  });
});

test("--diff は、コピー先で変えたファイル・無いファイル・足りない規則を出し、同じファイルは出さない", () => {
  withTemp((dest) => {
    exportTo(dest);
    writeFileSync(join(dest, "kit/verify.mjs"), `${readFileSync(join(dest, "kit/verify.mjs"), "utf8")}// 足した行\n`);
    rmSync(join(dest, ".githooks/pre-push"));
    writeFileSync(join(dest, ".claude/settings.json"), "{}\n");
    const r = exportTo(dest, "--diff");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kit\/verify\.mjs[^\n]*\n(?:.*\n)*?-\/\/ 足した行/);
    assert.match(r.stdout, /無い: \.githooks\/pre-push/);
    assert.match(r.stdout, /\.claude\/settings\.json[^\n]*\n(?:.*\n)*?\s+permissions\.deny: Bash\(\*--no-verify\*\)/);
    assert.doesNotMatch(r.stdout, /kit\/gate\.ts/);
  });
});

test("--diff は、秘密の値を含みうるファイル（.npmrc）の違いの行を出さず、違うことだけを知らせる", () => {
  withTemp((dest) => {
    exportTo(dest, "--preset", "node");
    const same = exportTo(dest, "--preset", "node", "--diff");
    assert.doesNotMatch(same.stdout, /\.npmrc/, "同じなら出さない");
    write(dest, ".npmrc", "//registry.example/:_authToken=SECRET-TOKEN\n");
    write(dest, ".nvmrc", "1\n");
    const r = exportTo(dest, "--preset", "node", "--diff");
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /SECRET-TOKEN|_authToken/);
    assert.match(r.stdout, /違う: \.npmrc\n\s+秘密の値[^\n]*\n\n/, "違うことと、違いを出さない理由だけを出す");
    assert.match(r.stdout, /違う: \.nvmrc[^\n]*\n@@[^\n]*\n-1\n/, "ほかのファイルの違いは出す");
  });
});

test("書き出した先（git のリポジトリ）で、文書の検査（kit/check-docs.mjs）が通る", () => {
  withTemp((dest) => {
    execFileSync("git", ["init", "-q"], { cwd: dest });
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    const config: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.ok(typeof config === "object" && config !== null);
    writeFileSync(
      join(dest, "kit.config.json"),
      JSON.stringify({
        ...config,
        project: { owner: "o", number: 1 },
        commands: { install: "true", check: "true", test: "true", secrets: "true", format: "true" },
        formatExtensions: [".md"],
        dependencyFiles: ["deps.txt"],
        docs: { rules: "docs/rules.md", devProcess: "docs/dev-process.md", shared: ["docs"] },
        bypass: { extensions: [".txt"], patterns: [{ pattern: "skip-this", why: "例" }] },
      }),
    );
    writeFileSync(join(dest, "CLAUDE.md"), "# 例\n");
    writeFileSync(join(dest, "docs/rules.md"), "# 業務ルール\n");
    writeFileSync(join(dest, ".gitignore"), ".claude/settings.local.json\n");
    const checkDocs = () => spawnSync("node", ["kit/check-docs.mjs"], { cwd: dest, encoding: "utf8" });
    // git がまだ何も管理していないとき（書き出した直後）と、書き出したファイルを git に足したとき
    const fresh = checkDocs();
    assert.equal(fresh.status, 0, fresh.stderr);
    execFileSync("git", ["add", "-A"], { cwd: dest });
    const added = checkDocs();
    assert.equal(added.status, 0, added.stderr);
  });
});

test("持ち出すファイルは、中核の一覧からプリセットに書いたものを除き、選んだプリセットのものを足す", () => {
  const parsed = parseManifest({
    core: { files: ["kit/", "docs/a.md"], create: { "kit.config.json": { project: {} } } },
    presets: { node: { description: "Node", files: ["kit/npm.ts", "biome.json"], create: {} } },
  });
  assert.ok("manifest" in parsed, JSON.stringify(parsed));
  const listed = ["kit/a.mjs", "kit/npm.ts", "docs/a.md", "docs/b.md", "biome.json", "src/app.ts"];
  assert.deepEqual(exportedFiles(parsed.manifest, [], listed), ["docs/a.md", "kit/a.mjs"]);
  assert.deepEqual(exportedFiles(parsed.manifest, ["node"], listed), [
    "biome.json",
    "docs/a.md",
    "kit/a.mjs",
    "kit/npm.ts",
  ]);
  const bad = parseManifest({ core: { files: [] }, presets: { x: { files: "a" } } });
  assert.ok("problems" in bad && bad.problems.length >= 3, JSON.stringify(bad));
});

test("このリポジトリの kit/manifest.json は、形が正しく、書いたファイルがある", () => {
  const parsed = parseManifest(json("kit/manifest.json"));
  assert.ok("manifest" in parsed, JSON.stringify(parsed));
  const { core, presets } = parsed.manifest;
  for (const part of [core, ...Object.values(presets)]) {
    for (const entry of part.files) assert.ok(existsSync(join(ROOT, entry)), `${entry} がある`);
    for (const source of Object.values(part.create)) {
      if (typeof source === "string") assert.ok(existsSync(join(ROOT, source)), `${source} がある`);
    }
    if (part.settings) assert.ok(existsSync(join(ROOT, part.settings)), `${part.settings} がある`);
  }
});

test(".kit-version は、写した元のコミット（-dirty を含む）・選んだプリセット・書けなかったファイルを書き、それらの行が無い古い形も読む", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const before = "89abcdef0123456789abcdef0123456789abcdef";
  const none = new Map<string, string>();
  assert.equal(formatKitVersion(sha, ["node", "x"], none), `${sha}\npresets: node x\n`);
  assert.equal(formatKitVersion(`${sha}-dirty`, [], none), `${sha}-dirty\npresets:\n`);
  const plain = { version: sha, commit: sha, source: null, unwritten: none };
  assert.deepEqual(parseKitVersion(`${sha}\npresets: node x\n`), { ...plain, presets: ["node", "x"] });
  assert.deepEqual(parseKitVersion(`${sha}-dirty\npresets:\n`), { ...plain, version: `${sha}-dirty`, presets: [] });
  assert.deepEqual(parseKitVersion(`${sha}\n`), { ...plain, presets: null }, "古い形");
  // 書けなかったファイル（パスに空白があってもよい）と、その中身の元の版
  const unwritten = new Map([
    ["docs/a b.md", before],
    ["kit/x.mjs", sha],
  ]);
  const text = `${sha}\npresets: node\nunwritten: ${before} docs/a b.md\nunwritten: ${sha} kit/x.mjs\n`;
  assert.equal(formatKitVersion(sha, ["node"], unwritten), text);
  assert.deepEqual(parseKitVersion(text), { ...plain, presets: ["node"], unwritten });
  assert.deepEqual(
    parseKitVersion(`${sha}\npresets:\nunwritten: main docs/a.md\nunwritten: ${sha}\n# unwritten: ${sha} docs/a.md\n`),
    { ...plain, presets: [] },
    "コミットの形でないもの、パスの無いもの、行の途中にあるものは読まない",
  );
  // Windows のエディタで保存した（改行が CRLF の）ものも読む
  assert.deepEqual(parseKitVersion(text.replaceAll("\n", "\r\n")), { ...plain, presets: ["node"], unwritten });
  assert.equal(parseKitVersion("main\npresets: node\n"), null, "1 行目がコミットの形でなければ読めない");
  assert.equal(parseKitVersion(`${sha}x\n`), null);
  assert.equal(parseKitVersion(`x${sha}\n`), null);
  // 元のリポジトリ。「owner/名前」の形でなければ、記録が無いとして読む
  const recorded = `${sha}\npresets: node\nsource: some-one/kit.repo_1\nunwritten: ${sha} kit/x.mjs\n`;
  const x = new Map([["kit/x.mjs", sha]]);
  assert.equal(formatKitVersion(sha, ["node"], x, "some-one/kit.repo_1"), recorded);
  assert.deepEqual(parseKitVersion(recorded), {
    ...plain,
    presets: ["node"],
    source: "some-one/kit.repo_1",
    unwritten: x,
  });
  for (const source of ["", "kit", "a/b/c", "a/b c", "a/b?x=1", "/b", "a/", "https://github.com/a/b", "# a/b"]) {
    assert.equal(parseKitVersion(`${sha}\npresets:\nsource: ${source}\n`)?.source, null, source);
  }
  assert.equal(parseKitVersion(`${sha}\npresets:\n# source: a/b\n`)?.source, null, "行の途中にあるものは読まない");
});

test("元のリポジトリの「owner/名前」は、origin の URL（https・ssh・scp の形）から読む。ローカルのパスなど、読めなければ null", () => {
  for (const url of [
    "https://github.com/some-one/kit.repo_1.git",
    "https://github.com/some-one/kit.repo_1",
    "https://github.com/some-one/kit.repo_1/",
    "https://user@github.com/some-one/kit.repo_1.git",
    "ssh://git@github.com/some-one/kit.repo_1.git",
    "git@github.com:some-one/kit.repo_1.git",
    "github-work:some-one/kit.repo_1\n",
  ]) {
    assert.equal(repoFromUrl(url), "some-one/kit.repo_1", url);
  }
  for (const url of [
    "",
    "/srv/git/some-one/kit.git",
    "/srv/git:some-one/kit.git",
    "../some-one/kit.git",
    "file:///srv/some-one/kit.git",
    "C:/git/some-one/kit.git",
    "https://example.com/group/some-one/kit.git",
    "https://github.com/kit.git",
    "git@github.com:some one/kit.git",
  ]) {
    assert.equal(repoFromUrl(url), null, url);
  }
});

test("書き出しと --update は、元のリポジトリを .kit-version に記録する。記録の無い今のコピー先にも、次の --update で入る", () => {
  withTemp((dir) => {
    const dest = join(dir, "dest");
    const version = () => readFileSync(join(dest, ".kit-version"), "utf8");
    mkdirSync(dest);
    const { src, commit, runAt } = kitSource(dir, {
      core: { files: ["docs/"], settings: "kit/settings.core.json", create: {} },
      presets: {},
    });
    const origin = (...args: string[]) => execFileSync("git", ["remote", ...args], { cwd: src });
    // origin が無ければ名前を読めないので、記録せずに知らせる（書き出しは続ける）
    write(src, "docs/a.md", "1\n");
    const head1 = commit("1");
    const unnamed = runAt(dest);
    assert.equal(unnamed.status, 0, unnamed.stderr);
    assert.equal(version(), `${head1}\npresets:\n`);
    assert.match(unnamed.stdout, /元のリポジトリ[^\n]*記録していません/);

    // 記録の無いコピー先（今までの版で書き出したもの）にも、--update で入る。書けなかったファイルの行より前に書く
    origin("add", "origin", "git@github.com:some-one/kit.git");
    write(src, "docs/a.md", "2\n");
    const head2 = commit("2");
    const updated = runAt(dest, "--update");
    assert.equal(updated.status, 0, updated.stdout + updated.stderr);
    assert.equal(version(), `${head2}\npresets:\nsource: some-one/kit\n`);
    assert.doesNotMatch(updated.stdout, /記録していません/);

    // 名前を読めない場所から上げても、前の記録を消さない
    origin("set-url", "origin", "/srv/kit.git");
    write(src, "docs/a.md", "3\n");
    const head3 = commit("3");
    assert.equal(runAt(dest, "--update").status, 0);
    assert.equal(version(), `${head3}\npresets:\nsource: some-one/kit\n`);
  });
});

test("Issue のテンプレートの projects は、コピー先の Project にする（分からなければ消す）", () => {
  const text = 'name: a\nprojects: ["me/2"]\nbody:\n';
  assert.equal(issueTemplateProject(text, { owner: "you", number: 5 }), 'name: a\nprojects: ["you/5"]\nbody:\n');
  assert.equal(issueTemplateProject(text, null), "name: a\nbody:\n");
  assert.equal(issueTemplateProject("name: a\n", null), "name: a\n");
});

test("違いは、行の前に -（コピー先にだけある）と +（元にだけある）を付け、前後の行を添えて出す", () => {
  const target = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
  const source = "1\n2\n3\n4\nX\n6\n7\n8\n9\n";
  assert.equal(lineDiff(target, source), "@@ 3 行目から @@\n 3\n 4\n-5\n+X\n 6\n 7\n");
  assert.equal(lineDiff(target, target), "");
});

test("Node のプリセットで書き出した先でも、依存を入れる手順と npm install・npm ci は allowScripts に載っていないスクリプトを動かさずに止める", () => {
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "node");
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dest, "kit.config.json"), "utf8"), /"install": "node kit\/npm-install\.mjs"/);
    // 止める振る舞いは test/npm-install.test.ts が本物の npm で確かめる。書き出した先の手順のファイルと、npm install・npm ci が
    // 読む .npmrc が同じなら、同じ守りになる
    for (const file of ["kit/npm-install.mjs", "kit/npm.ts", ".npmrc"]) {
      assert.equal(readFileSync(join(dest, file), "utf8"), read(file), `${file} を同じ中身で写す`);
    }
  });
});

test("このリポジトリと、Node のプリセットで書き出した先では、.npmrc を変えた PR で /security-review も行う", () => {
  /** kit.config.json の securityReviewPaths（文字列の配列でなければ空） */
  const reviewPaths = (text: string): string[] => {
    const config: unknown = JSON.parse(text);
    const paths = typeof config === "object" && config !== null && "securityReviewPaths" in config;
    const value: unknown = paths ? config.securityReviewPaths : [];
    return Array.isArray(value) ? value.filter((p) => typeof p === "string") : [];
  };
  assert.deepEqual(securityReviewFiles([".npmrc"], reviewPaths(read("kit.config.json"))), [".npmrc"], "このリポジトリ");
  withTemp((dest) => {
    assert.equal(exportTo(dest, "--preset", "node").status, 0);
    const exported = reviewPaths(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.deepEqual(securityReviewFiles([".npmrc"], exported), [".npmrc"], "書き出した先（ひな形）");
  });
});
