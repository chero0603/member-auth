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
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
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
  addedReviewPaths,
  addSettings,
  exportedFiles,
  formatKitVersion,
  isOmitted,
  issueTemplateProject,
  missingSettings,
  parseKitVersion,
  parseManifest,
  withoutOmitted,
} from "../kit/export.ts";
import { isRecord, parseKitConfig } from "../kit/config.ts";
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

test("中核だけでも GitHub の流れを足しても、どのファイルにもこのリポジトリの名前・owner・wrangler・npm が無い", () => {
  withTemp((dest) => {
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(dest, "kit/run.mjs")), "kit/ を写す");
    assert.deepEqual(hits(dest, FORBIDDEN), []);
  });
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "github");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(dest, "kit/verify.mjs")), "GitHub の流れの kit/ のファイルを写す");
    assert.ok(existsSync(join(dest, ".agents/skills/issue-run/SKILL.md")), "スキルを写す");
    for (const agent of ["reviewer", "security-reviewer"]) {
      assert.ok(existsSync(join(dest, `.claude/agents/${agent}.md`)), `/pr-merge が呼ぶ審査役 ${agent} を写す`);
    }
    assert.ok(existsSync(join(dest, "docs/dev-process.md")), "開発の進め方の文書を写す");
    assert.ok(!existsSync(join(dest, "kit/npm.ts")), "Node のプリセットのファイルは写さない");
    assert.deepEqual(hits(dest, FORBIDDEN), []);
  });
});

test("中核のファイルには、ミューテーションテストの道具の名前が無い（対象とコマンドは kit.config.json、設定は Node のプリセット）", () => {
  const parsed = parseManifest(json("kit/manifest.json"));
  assert.ok("manifest" in parsed, JSON.stringify(parsed));
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  const core = exportedFiles(parsed.manifest, ["github"], tracked);
  assert.ok(
    core.includes("kit/run.mjs") &&
      core.includes("kit/review-input.mjs") &&
      core.includes(".agents/skills/pr-merge/SKILL.md"),
    "中核と GitHub の流れを選べている",
  );
  // 書き出した先ではなく git に載せた中身（index）を見る。変異を当てているあいだは、作業ツリーの kit/ のファイルを、道具が
  // 変異を埋め込んだ中身（道具の名前を含む）に書き換えるため
  const r = spawnSync("git", ["grep", "--cached", "-n", "-i", "-I", "-e", "stryker", "--", ...core], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(r.status, 1, `中核に道具の名前がある:\n${r.stdout}${r.stderr}`);
});

test("Node のプリセットを足して書き出しても、このリポジトリの名前・owner・wrangler は無い", () => {
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "node", "--preset", "github");
    assert.equal(r.status, 0, r.stderr);
    for (const file of ["kit/npm.ts", "biome.json", ".github/workflows/ci.yml", "tsconfig.json", ".oxlintrc.json"]) {
      assert.ok(existsSync(join(dest, file)), `${file} を書く`);
    }
    assert.deepEqual(hits(dest, [repo, owner, "wrangler"]), []);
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
  assert.ok(isRecord(core));
  assert.deepEqual(
    missingSettings(addSettings(core, json("kit/node/settings.json")), json(".claude/settings.json")),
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

/** 手入れのプリセット（計測、振り返り、定期の起動）のファイル */
const UPKEEP = [
  ".agents/skills/process-review/SKILL.md",
  "docs/upkeep.md",
  ...["attention", "metrics", "weekly"].flatMap((name) => [`kit/${name}.mjs`, `kit/${name}.ts`]),
  "kit/project.mjs",
  "kit/review-due.ts",
];

test("計測・振り返り・定期の起動は、中核だけの書き出しでは写さず、中核のどのファイルも触れない", () => {
  withTemp((dest) => {
    assert.equal(exportTo(dest).status, 0);
    assert.deepEqual(
      UPKEEP.filter((file) => existsSync(join(dest, file))),
      [],
    );
    const left = hits(dest, ["metrics.", "weekly", "attention.", "project.mjs", "review-due", "upkeep.md"]);
    // 写すものの一覧（kit/manifest.json）には、プリセットのファイルの名前がある
    assert.deepEqual(
      left.filter((hit) => !hit.startsWith("kit/manifest.json:")),
      [],
    );
  });
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "github", "--preset", "upkeep");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      UPKEEP.filter((file) => !existsSync(join(dest, file))),
      [],
    );
    assert.deepEqual(hits(dest, FORBIDDEN), []);
  });
});

test("人向けの解説のスキルと、Issue の artifact に出すスクリプトは、explain を選んだときだけ書き出す（解説は任意のため）", () => {
  const files = [".agents/skills/explain-changes/SKILL.md", "kit/explain-publish.mjs"];
  withTemp((dest) => {
    assert.equal(exportTo(dest).status, 0);
    for (const file of files) assert.ok(!existsSync(join(dest, file)), `中核だけなら ${file} を写さない`);
  });
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "github", "--preset", "explain");
    assert.equal(r.status, 0, r.stderr);
    for (const file of files) assert.ok(existsSync(join(dest, file)), `選べば ${file} を写す`);
    assert.deepEqual(hits(dest, FORBIDDEN), []);
  });
});

test("無人実行の隔離環境（使い方と限界の文書、起動の入口、イメージとプロキシと確かめ）と kit.config.json のひな形は、sandbox を選んだときだけ書き出す（Docker が要り、任意のため）", () => {
  const files = ["docs/sandbox.md", "kit/sandbox/Dockerfile", "kit/sandbox/proxy.mjs", "kit/sandbox/probe.mjs"];
  const scripts = ["kit/sandbox.mjs", "kit/sandbox.ts"];
  withTemp((dest) => {
    assert.equal(exportTo(dest, "--preset", "github").status, 0);
    for (const file of [...files, ...scripts])
      assert.ok(!existsSync(join(dest, file)), `選ばなければ ${file} を写さない`);

    assert.equal(field(JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8")), "sandbox"), undefined);
  });
  withTemp((dest) => {
    assert.match(exportTo(dest, "--preset", "sandbox").stderr, /sandbox（github）/, "Issue の手順と gh を使う");
  });
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "github", "--preset", "sandbox");
    assert.equal(r.status, 0, r.stderr);
    for (const file of [...files, ...scripts]) assert.ok(existsSync(join(dest, file)), `選べば ${file} を写す`);
    const sandbox = field(JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8")), "sandbox");
    const real = json("kit.config.json");
    assert.ok(isRecord(real));
    const parsed = parseKitConfig({ ...real, sandbox });
    assert.ok(
      "config" in parsed && parsed.config.sandbox,
      `ひな形の sandbox はそのまま使える形: ${JSON.stringify(parsed)}`,
    );
    assert.ok(!parsed.config.sandbox.allow.includes("registry.npmjs.org"), "言語ごとの取得元は移植先で足す");
    assert.deepEqual(hits(dest, [repo, owner, "wrangler"]), []);
  });
});

test("/issue-loop の手順と進行条件は github を選んだときだけ写し、本体の SKILL.md には Claude Code にしか無い道具の名前が無い（並列の手順は別ファイル。書き出した先の文書の検査は、下の check-docs のテスト）", () => {
  const files = [
    ".agents/skills/issue-loop/SKILL.md",
    ".agents/skills/issue-loop/parallel.md",
    ".agents/skills/issue-loop/agents/openai.yaml",
    "kit/issue-loop.ts",
  ];
  withTemp((dest) => {
    assert.equal(exportTo(dest).status, 0);
    assert.deepEqual(
      files.filter((file) => existsSync(join(dest, file))),
      [],
      "検査だけの構成には写さない",
    );
  });
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "github");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      files.filter((file) => !existsSync(join(dest, file))),
      [],
    );
    // kit/check-docs.mjs が止める名前と、Claude Code の作業者の道具（Agent の isolation、SendMessage）と Orca の手順
    const skill = readFileSync(join(dest, ".agents/skills/issue-loop/SKILL.md"), "utf8");
    for (const word of [
      "AskUserQuestion",
      "run_in_background",
      "subagent_type",
      "/code-review",
      "isolation",
      "SendMessage",
      "orca orchestration",
    ])
      assert.ok(!skill.includes(word), word);
    assert.match(readFileSync(join(dest, ".agents/skills/issue-loop/parallel.md"), "utf8"), /run_in_background/);
  });
});

test("GitHub の流れを選ぶと、.agents/skills/ のスキルと、そこを指す .claude/skills のリンクができる（Claude Code は .claude/skills だけを読む）。もう一度の書き出しと --diff は、同じリンクを同じものと扱う", () => {
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "github");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(dest, ".agents/skills/issue-run/SKILL.md")), "スキルの本体を写す");
    assert.ok(lstatSync(join(dest, ".claude/skills")).isSymbolicLink(), ".claude/skills をリンクにする");
    assert.equal(readlinkSync(join(dest, ".claude/skills")), "../.agents/skills");
    assert.ok(existsSync(join(dest, ".claude/skills/issue-run/SKILL.md")), "リンクから読める");
    const again = exportTo(dest, "--preset", "github");
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stdout, /\.claude\/skills/);
    const diff = exportTo(dest, "--diff");
    assert.equal(diff.status, 0, diff.stderr);
    assert.doesNotMatch(diff.stdout, /\.claude\/skills/);
  });
});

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

test("中核だけでも全プリセットを選んでも操作の事前許可を配らない", () => {
  for (const names of [[], ["github", "node", "upkeep", "explain", "sandbox"]]) {
    withTemp((dest) => {
      const result = exportTo(dest, ...names.flatMap((name) => ["--preset", name]));
      assert.equal(result.status, 0, result.stderr);
      const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
      const permissions = field(settings, "permissions");
      assert.ok(isRecord(permissions));
      assert.equal(permissions["allow"], undefined);
    });
  }
});

/** dir の file（フックの設定）が呼ぶ .claude/hooks/ のスクリプトの名前（並べ替えて重なりを除く） */
const hookScripts = (dir: string, file: string) =>
  [...new Set(readFileSync(join(dir, file), "utf8").match(/(?<=\.claude\/hooks\/)[\w-]+\.mjs/g) ?? [])].sort();

test("中核だけでも全プリセットを選んでも、表示・言語・プラグインの好みを配らず、Claude と Codex に同じ中核のフックだけを入れる。直後の --diff は違いを出さない", () => {
  for (const names of [[], ["github", "node", "upkeep", "explain", "sandbox"]]) {
    withTemp((dest) => {
      const result = exportTo(dest, ...names.flatMap((name) => ["--preset", name]));
      assert.equal(result.status, 0, result.stderr);
      const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
      assert.ok(isRecord(settings));
      assert.deepEqual(Object.keys(settings).sort(), ["hooks", "permissions"]);
      const scripts = hookScripts(dest, ".claude/settings.json");
      assert.deepEqual(scripts, ["merge-gate.mjs", "private-files.mjs", "stop-check.mjs"]);
      assert.deepEqual(hookScripts(dest, ".codex/hooks.json"), scripts);
      const diff = exportTo(dest, ...names.flatMap((name) => ["--preset", name]), "--diff");
      assert.equal(diff.status, 0, diff.stderr);
      assert.doesNotMatch(diff.stdout, /違う: \.codex\/hooks\.json/);
    });
  }
});

/** 書き出した先のフックの答え（止めたら deny、通したら allow、それ以外は終了コード） */
const hookAt = (dest: string, script: string, input: unknown) => {
  const r = spawnSync("node", [join(dest, ".claude/hooks", script)], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  return r.status !== 0 ? `exit ${r.status}` : /"permissionDecision":"deny"/.test(r.stdout) ? "deny" : "allow";
};

/** 書き出した先の merge-gate.mjs が Bash のコマンドを止めた理由（止めなければ null） */
const gateReason = (dest: string, input: unknown) => {
  const r = spawnSync("node", [join(dest, ".claude/hooks/merge-gate.mjs")], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return /"permissionDecision":"deny"/.test(r.stdout) ? r.stdout : null;
};
const FLOW_COMMANDS = [
  "git push origin HEAD:refs/heads/master",
  "gh pr merge 1",
  "git push origin main",
  "gh api repos/o/r/statuses/" + "a".repeat(40),
];

test("書き出したフックは、直接マージ・合格の記録の手書き・main への push・強制 push・フックの迂回をどの構成でも止め、kit/merge.mjs は GitHub の流れを入れた先でだけ案内する", () => {
  for (const github of [false, true])
    withTemp((dest) => {
      assert.equal(exportTo(dest, ...(github ? ["--preset", "github"] : [])).status, 0);
      const bash = (command: string) => gateReason(dest, { tool_name: "Bash", tool_input: { command } });
      for (const command of ["git push --force origin x", "git push origin +x", "git commit --no-verify -m x"])
        assert.ok(bash(command), `${command}（github: ${github}）`);
      const merge = bash("gh pr merge 1");
      for (const reason of [
        ...FLOW_COMMANDS.map(bash),
        gateReason(dest, { tool_name: "mcp__github__merge_pull_request", tool_input: {} }),
      ]) {
        assert.ok(reason, `github: ${github}`);
        if (!github) assert.doesNotMatch(reason, /kit\/merge\.mjs|kit\/verify\.mjs/, "無い関門を案内しない");
      }
      if (github) assert.match(merge ?? "", /node kit\/merge\.mjs/);
    });
});

test("GitHub の流れの書き出し先で kit/merge.mjs が消えても、直接マージと main への push を止める", () => {
  withTemp((dest) => {
    assert.equal(exportTo(dest, "--preset", "github").status, 0);
    rmSync(join(dest, "kit/merge.mjs"));
    for (const command of FLOW_COMMANDS)
      assert.ok(gateReason(dest, { tool_name: "Bash", tool_input: { command } }), command);
    assert.ok(gateReason(dest, { tool_name: "mcp__github__merge_pull_request", tool_input: {} }), "MCP のマージ");
  });
});

test("書き出したフックも確かめを飛ばすコミットだけを止める", () => {
  withTemp((dest) => {
    exportTo(dest);
    const hook = (command: string) => hookAt(dest, "merge-gate.mjs", { tool_name: "Bash", tool_input: { command } });
    for (const command of [
      "git commit -n -m x",
      "git commit -q -n -F -",
      "git commit --no-verify -m x",
      "git commit -q -F - --no-verify",
    ]) {
      assert.equal(hook(command), "deny", command);
    }
    assert.equal(hook("git commit -q -F -"), "allow");
    assert.equal(hook("git commit -m '説明 --no-verify' | head -n 5"), "allow");
    assert.equal(hook("cat .env"), "deny");
  });
});

test("書き出した先でも、Codex のフックの配線（.codex/hooks.json）ができ、秘密の値のファイルの拒否はコピー先の deny の一覧で効く", () => {
  withTemp((dest) => {
    exportTo(dest);
    assert.deepEqual(hookScripts(dest, ".codex/hooks.json"), hookScripts(dest, ".claude/settings.json"));
    const open = (file: string) =>
      hookAt(dest, "private-files.mjs", { tool_name: "Read", tool_input: { path: join(dest, file) } });
    assert.equal(open(".env"), "deny");
    assert.equal(open("README.md"), "allow");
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
    assert.deepEqual(permissionsOf(dest, "allow"), own.permissions.allow, "移植先の許可を増減しない");
    assert.partialDeepStrictEqual(settings, {
      model: "own",
      permissions: { defaultMode: "acceptEdits" },
      enabledPlugins: { "code-review@claude-plugins-official": true },
    });
    assert.deepEqual(missingSettings(json("kit/settings.core.json"), settings), []);
    assert.doesNotMatch(r.stdout, /既存の値と違うので変えなかった/);
    assert.equal(text.split('"Bash(node kit/verify.mjs)"').length, 2, "すでにある規則は重ねない");
    assert.match(r.stdout, /足しました[^\n]*\n(?:.*\n)*?\s+permissions\.deny: Bash\(git commit -n\*\)/);
    assert.match(
      r.stdout,
      /hooks\.PreToolUse（Bash\|mcp__\.\*github\.\*）: node "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/merge-gate\.mjs"/,
    );
  });
});

/** base の下の file に text を書く（ディレクトリが無ければ作る） */
const write = (base: string, file: string, text: string) => {
  mkdirSync(join(base, file, ".."), { recursive: true });
  writeFileSync(join(base, file), text);
};

/** dir で git を動かし、出力を返す */
const gitIn = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    encoding: "utf8",
  }).trim();

/** dir の下に、書き出しのスクリプトと manifest を持つ元の git リポジトリ（src）を作る。版は commit で重ねる */
const kitSource = (dir: string, manifest: unknown) => {
  const src = join(dir, "src");
  const git = (...args: string[]) => gitIn(src, ...args);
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

test("--update は、中核から選んでいないプリセットに移ったファイルを、その名前を添えて挙げる。消してプリセットを足せば、今の版で写し直す", () => {
  withTemp((dir) => {
    const core = { files: ["docs/"], settings: "kit/settings.core.json", create: {} };
    const { src, commit, runAt } = kitSource(dir, { core, presets: {} });
    const dest = join(dir, "dest");
    mkdirSync(dest);
    const save = () => {
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "-q", "-m", "x");
    };
    for (const file of ["docs/a.md", "docs/moved.md"]) write(src, file, "1\n");
    commit("1");
    gitIn(dest, "init", "-q");
    assert.equal(runAt(dest).status, 0);
    save();
    const extra = { description: "extra", files: ["docs/moved.md"], create: {} };
    write(src, "kit/manifest.json", JSON.stringify({ core, presets: { extra } }));
    write(src, "docs/moved.md", "2\n");
    commit("2");
    const r = runAt(dest, "--update");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /無くなった[^\n]*presets: の行[^\n]*\n\s+docs\/moved\.md（プリセット extra に移った）\n/);

    // 案内のとおりにする
    rmSync(join(dest, "docs/moved.md"));
    write(dest, ".kit-version", readFileSync(join(dest, ".kit-version"), "utf8").replace("presets:", "presets: extra"));
    save();
    const again = runAt(dest, "--update");
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(readFileSync(join(dest, "docs/moved.md"), "utf8"), "2\n");
    assert.doesNotMatch(again.stdout, /無くなった/);
  });
});

test("--update は、ディレクトリだった場所がリンクに変わった版へ上げるとき、まだディレクトリのコピー先では理由を出して止まり、消してコミットすればリンクにする（リンク越しに見えるファイルを、無くなったものとして挙げない）", () => {
  withTemp((dir) => {
    const { src, commit, runAt } = kitSource(dir, {
      core: { files: ["skills/"], settings: "kit/settings.core.json", create: {} },
      presets: {},
    });
    write(src, "skills/a.md", "1\n");
    commit("1");
    const dest = join(dir, "dest");
    mkdirSync(dest);
    gitIn(dest, "init", "-q");
    assert.equal(runAt(dest).status, 0);
    const save = () => {
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "-q", "-m", "x");
    };
    save();
    // 次の版で、本体を real/ に移し、skills を real を指すリンクにした
    write(
      src,
      "kit/manifest.json",
      JSON.stringify({
        core: { files: ["real/", "skills"], settings: "kit/settings.core.json", create: {} },
        presets: {},
      }),
    );
    gitIn(src, "mv", "skills", "real");
    write(src, "real/a.md", "2\n");
    symlinkSync("real", join(src, "skills"));
    commit("2");

    assert.match(runAt(dest, "--diff").stdout, /違う: skills（real を指すシンボリックリンクにします/);
    const stopped = runAt(dest, "--update");
    assert.equal(stopped.status, 1, stopped.stdout);
    assert.match(stopped.stdout, /シンボリックリンクにする場所[^\n]*\n\s+skills（real を指す）\n/);
    assert.equal(readFileSync(join(dest, "skills/a.md"), "utf8"), "1\n", "何も変えない");

    // 案内のとおり、ディレクトリを消してコミットする
    rmSync(join(dest, "skills"), { recursive: true });
    save();
    const r = runAt(dest, "--update");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readlinkSync(join(dest, "skills")), "real");
    assert.equal(readFileSync(join(dest, "real/a.md"), "utf8"), "2\n");
    assert.doesNotMatch(r.stdout, /無くなった/);
  });
});

test("前の版から今の版のひな形で足した securityReviewPaths のうち、コピー先に無いものを挙げる（コピー先で消した前からのパスは挙げない）", () => {
  const paths = (...p: unknown[]) => ({ securityReviewPaths: p });
  assert.deepEqual(addedReviewPaths(paths("a/", "x/"), paths("a/", "x/", "b/", "c/"), paths("a/", "c/")), ["b/"]);
  assert.deepEqual(
    addedReviewPaths(paths("a/"), paths("a/"), paths()),
    [],
    "前の版からあるパスは、コピー先に無くても挙げない",
  );
  // 形の違う値は空とみなす（前の版に無い・読めない、コピー先が読めない）
  assert.deepEqual(addedReviewPaths(null, paths("a/", 1, "b/"), { securityReviewPaths: "a/" }), ["a/", "b/"]);
  assert.deepEqual(addedReviewPaths("x", { securityReviewPaths: "a/" }, {}), []);
});

test("--update は、今の版のひな形で足した securityReviewPaths がコピー先の kit.config.json に無ければ、挙げて 1 で終える（コピー先のファイルは書き換えない）", () => {
  withTemp((dir) => {
    const manifest = {
      core: { files: ["docs/"], settings: "kit/settings.core.json", create: { "kit.config.json": "kit/tpl.json" } },
      presets: {},
    };
    const { src, commit, runAt } = kitSource(dir, manifest);
    write(src, "docs/a.md", "1\n");
    write(src, "kit/tpl.json", JSON.stringify({ securityReviewPaths: ["a/", "x/"] }));
    commit("1");
    const dest = join(dir, "dest");
    mkdirSync(dest);
    gitIn(dest, "init", "-q");
    assert.equal(runAt(dest).status, 0);
    // コピー先で x/ を外した
    write(dest, "kit.config.json", JSON.stringify({ securityReviewPaths: ["a/"] }));
    const save = () => {
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "-q", "-m", "x");
    };
    save();
    write(src, "kit/tpl.json", JSON.stringify({ securityReviewPaths: ["a/", "x/", "b/"] }));
    commit("2");
    const r = runAt(dest, "--update");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /securityReviewPaths に、今の版で足した次のパスがありません[^\n]*\n\s+b\/\n/);
    assert.doesNotMatch(r.stdout, /^\s+x\/$/m, "コピー先で外したパスは挙げない");
    assert.equal(readFileSync(join(dest, "kit.config.json"), "utf8"), JSON.stringify({ securityReviewPaths: ["a/"] }));

    write(dest, "kit.config.json", JSON.stringify({ securityReviewPaths: ["a/", "b/"] }));
    save();
    const again = runAt(dest, "--update");
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /securityReviewPaths/);
  });
});

test("検査だけで書き出した先の .kit-version に github を足して --update すると、github の審査の対象（.github/）がコピー先に無いことを挙げて 1 で終える", () => {
  withTemp((dir) => {
    const dest = join(dir, "project");
    mkdirSync(dest);
    gitIn(dest, "init", "-q");
    assert.equal(exportTo(dest).status, 0);
    const version = readFileSync(join(dest, ".kit-version"), "utf8").split("\n");
    assert.equal(version[1], "presets:");
    write(dest, ".kit-version", [version[0], "presets: github", ...version.slice(2)].join("\n"));
    gitIn(dest, "add", "-A");
    gitIn(dest, "commit", "--no-verify", "-qm", "github を足す");
    const r = exportTo(dest, "--update");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /securityReviewPaths に、今の版で足した次のパスがありません[^\n]*\n(?:\s+\S+\n)*\s+\.github\/\n/,
    );

    const config: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.ok(isRecord(config));
    const paths = [...reviewPaths(JSON.stringify(config)), ".github/"];
    write(dest, "kit.config.json", `${JSON.stringify({ ...config, securityReviewPaths: paths }, null, 2)}\n`);
    gitIn(dest, "add", "-A");
    gitIn(dest, "commit", "--no-verify", "-qm", "審査の対象に .github/ を足す");
    const again = exportTo(dest, "--update");
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /securityReviewPaths/);
  });
});

/** 中核が docs/ と Issue のテンプレート、プリセット p が preset/・.npmrc、q が other/ の元と、p で書き出してコミットしたコピー先 */
const updatable = (dir: string) => {
  const source = kitSource(dir, {
    core: { files: ["docs/", ".github/ISSUE_TEMPLATE/"], settings: "kit/settings.core.json", create: {} },
    presets: {
      p: { description: "p", files: ["preset/", ".npmrc"], create: {} },
      q: { description: "q", files: ["other/"], create: {} },
    },
  });
  const { src, commit } = source;
  const dest = join(dir, "dest");
  mkdirSync(dest);
  const git = (...args: string[]) => gitIn(dest, ...args);
  git("init", "-q");
  /** 元の files を text にした版を作る */
  const release = (text: string, files: string[]) => {
    for (const file of files) write(src, file, text);
    return commit(text);
  };
  const run = (...args: string[]) => source.runAt(dest, ...args);
  const text = (file: string) => readFileSync(join(dest, file), "utf8");
  const save = () => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "x");
  };
  write(src, ".github/ISSUE_TEMPLATE/task.yml", 'name: 1\nprojects: ["me/2"]\n');
  const lines = "a\nb\nc\nd\ne\nf\ng\n";
  const head = release(lines, ["docs/a.md", "docs/b.md", "docs/gone.md", "preset/a.md", "other/a.md", ".npmrc"]);
  assert.equal(run("--update").status, 1, ".kit-version が無いコピー先では止まる");
  assert.equal(run("--preset", "p").status, 0);
  assert.equal(text(".kit-version"), `${head}\npresets: p\n`, "選んだプリセットを記録する");
  save();
  return { src, dest, git, release, run, text, save, lines, head };
};

test("--update は、手元の変更を残したまま今の版の変更を合わせ、増えたものを写し、無くなったものを挙げて、0 で終える", () => {
  withTemp((dir) => {
    const { src, dest, release, run, text, save, lines } = updatable(dir);
    // 書き出した後で Project を埋めた。Issue のテンプレートは、それだけでは手元の変更にならない
    write(dest, "kit.config.json", JSON.stringify({ project: { owner: "you", number: 5 } }));
    write(dest, "docs/b.md", lines.replace("e", "手元"));
    write(dest, ".npmrc", `${lines}_authToken=SECRET-TOKEN\n`);
    if (platform() !== "win32") chmodSync(join(dest, "docs/a.md"), 0o600);
    save();
    const next = lines.replace("a", "A");
    rmSync(join(src, "docs/gone.md"));
    write(src, ".github/ISSUE_TEMPLATE/task.yml", 'name: 2\nprojects: ["me/2"]\n');
    write(src, "kit/settings.core.json", JSON.stringify({ permissions: { allow: ["Bash(a)", "Bash(b)"] } }));
    const files = ["docs/a.md", "docs/b.md", "docs/added.md", "preset/a.md", "other/a.md", ".npmrc"];
    if (platform() !== "win32") chmodSync(join(src, "docs/a.md"), 0o755);
    const head = release(next, files);

    const r = run("--update");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(text("docs/a.md"), next, "手元で変えていないファイルは今の版にする");
    assert.equal(text("docs/b.md"), next.replace("e", "手元"), "手元の変更と今の版の変更の両方が入る");
    assert.equal(text("docs/added.md"), next, "今の版で増えたファイルを写す");
    assert.equal(text("preset/a.md"), next, "記録したプリセットのファイルも今の版にする");
    assert.ok(!existsSync(join(dest, "other/a.md")), "記録に無いプリセットのファイルは写さない");
    assert.equal(text(".npmrc"), `${next}_authToken=SECRET-TOKEN\n`);
    assert.doesNotMatch(r.stdout + r.stderr, /SECRET-TOKEN/, "秘密の値を画面に出さない");
    assert.equal(text(".github/ISSUE_TEMPLATE/task.yml"), 'name: 2\nprojects: ["you/5"]\n');
    assert.equal(text("docs/gone.md"), lines, "今の版で無くなったファイルは消さない");
    assert.match(r.stdout, /無くなった[^\n]*\n\s+docs\/gone\.md\n/);
    assert.deepEqual(JSON.parse(text(".claude/settings.json")), { permissions: { allow: ["Bash(a)", "Bash(b)"] } });
    assert.equal(text(".kit-version"), `${head}\npresets: p\n`);
    if (platform() !== "win32")
      assert.equal(statSync(join(dest, "docs/a.md")).mode & 0o777, 0o700, "実行できるようにし、読める人は広げない");

    // Project を替えれば入れ直し、コピー先で書き換えた projects（Project を 2 つ）は手元の変更として残す
    write(dest, "kit.config.json", JSON.stringify({ project: { owner: "you", number: 6 } }));
    save();
    assert.equal(run("--update").status, 0);
    assert.equal(text(".github/ISSUE_TEMPLATE/task.yml"), 'name: 2\nprojects: ["you/6"]\n');
    write(dest, ".github/ISSUE_TEMPLATE/task.yml", 'name: 2\nprojects: ["you/6", "you/7"]\n');
    save();
    assert.equal(run("--update").status, 0);
    assert.equal(text(".github/ISSUE_TEMPLATE/task.yml"), 'name: 2\nprojects: ["you/6", "you/7"]\n');
  });
});

test("--update は、手元の変更とぶつかったところに印を付け、ファイルを挙げて 1 で終える。直してコミットすれば、次は 0 で終える", () => {
  withTemp((dir) => {
    const { dest, release, run, text, save, lines } = updatable(dir);
    write(dest, "docs/a.md", lines.replace("a", "手元"));
    // 今の版で増えるファイルと同じパスに、コピー先が自分のファイルを持つ
    write(dest, "docs/added.md", "自前\n");
    save();
    const head = release(lines.replace("a", "A"), ["docs/a.md", "docs/b.md", "docs/added.md"]);
    const r = run("--update");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /ぶつかった[^\n]*\n\s+docs\/a\.md\n\s+docs\/added\.md\n/);
    assert.equal(
      text("docs/a.md"),
      `<<<<<<< コピー先\n手元\n=======\nA\n>>>>>>> 今の版\n${lines.slice(2)}`,
      "どちらの中身も残す",
    );
    assert.match(text("docs/added.md"), /自前/);
    assert.equal(text("docs/b.md"), lines.replace("a", "A"), "ほかのファイルは今の版にする");
    assert.equal(text(".kit-version"), `${head}\npresets: p\n`);
    write(dest, "docs/a.md", lines.replace("a", "手元A"));
    write(dest, "docs/added.md", lines);
    save();
    const again = run("--update");
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(text("docs/a.md"), lines.replace("a", "手元A"), "直したものは、そのまま残る");
  });
});

test("--update は、コピー先の git で戻せないときと、書けない場所があるときは、何も変えずに止まる", () => {
  withTemp((dir) => {
    const { dest, git, release, run, text, save, lines, head } = updatable(dir);
    const next = release("2\n", ["docs/a.md", "docs/b.md", "docs/out/x.md"]);
    /** 止まって、理由 reason を出し、コピー先の before（git status）を変えない */
    const stops = (reason: RegExp, ...args: string[]) => {
      const before = git("status", "--porcelain");
      const r = run("--update", ...args);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, reason);
      assert.equal(git("status", "--porcelain"), before);
      assert.equal(text("docs/b.md"), lines);
    };
    stops(/使い方/, "--preset", "p");
    stops(/使い方/, "--no-preset");

    // 途中で止まった（a だけを書いた後の）形。git で戻せば、やり直せる
    write(dest, "docs/a.md", "2\n");
    stops(/未コミットの変更[^\n]*git restore/);
    git("restore", ".");

    const outside = join(dir, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(dest, "docs/out"), "junction");
    save();
    stops(/何も変えずに止まります/);
    assert.deepEqual(readdirSync(outside), [], "リンクの先には書かない");
    rmSync(join(dest, "docs/out"), { recursive: true });

    // git が管理していないファイルは、git で戻せない
    for (const file of [".npmrc", ".claude/settings.json"]) {
      write(dest, ".gitignore", `${file}\n`);
      git("rm", "-q", "--cached", file);
      save();
      stops(/何も変えずに止まります/);
      assert.ok(run("--update").stdout.includes(`戻せないファイル:\n  ${file}\n`), file);
      rmSync(join(dest, ".gitignore"));
      save();
    }

    // 書き込みを断られる場所（Windows と root では、アクセス権で断てない）
    if (userInfo().uid > 0) {
      for (const [path, mode] of [
        [".kit-version", 0o444],
        [".claude/settings.json", 0o444],
        ["docs/b.md", 0o444],
        ["docs", 0o555],
      ] as const) {
        const original = statSync(join(dest, path)).mode;
        chmodSync(join(dest, path), mode);
        stops(/何も変えずに止まります/);
        chmodSync(join(dest, path), original);
      }
    }

    // git の状態を読めない
    const index = readFileSync(join(dest, ".git/index"));
    writeFileSync(join(dest, ".git/index"), "壊れた");
    assert.match(run("--update").stderr, /git の状態を読めません/);
    writeFileSync(join(dest, ".git/index"), index);

    for (const [version, reason] of [
      [`${head}\n`, /プリセットの記録がありません[^\n]*2 行目に「presets: <名前>」/],
      [`${head}\npresets: constructor\n`, /プリセット constructor はありません/],
      ["main\npresets: p\n", /コミットの形ではありません/],
      [`${"0".repeat(40)}\npresets: p\n`, /git fetch/],
    ] as const) {
      write(dest, ".kit-version", version);
      save();
      stops(reason);
    }
    write(dest, ".kit-version", `${head}\npresets: p\n`);
    save();
    const r = run("--update");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(text("docs/out/x.md"), "2\n");
    assert.equal(text(".kit-version"), `${next}\npresets: p\n`);

    // git のリポジトリでないコピー先
    rmSync(join(dest, ".git"), { recursive: true, force: true });
    assert.match(run("--update").stderr, /git のリポジトリの直下/);
  });
});

test("コピー先の .claude/settings.json がシンボリックリンクなら、触らずに、足りない規則を挙げる。--update は、足りなければ 1 で終える", () => {
  // Windows では、ファイルへのリンクを作るのに管理者の権限が要るので、ディレクトリへのリンク（junction）だけを確かめる
  withTemp((dir) => {
    const dest = join(dir, "dest");
    const shared = join(dir, "shared");
    mkdirSync(join(dest, ".claude"), { recursive: true });
    mkdirSync(shared);
    symlinkSync(shared, join(dest, ".claude/settings.json"), "junction");
    const r = exportTo(dest);
    assert.equal(r.status, 0, "ふつうの書き出しは 0");
    assert.match(r.stdout, /手で足してください:\n(?:.*\n)*?\s+permissions\.deny: Bash\(git commit -n\*\)\n/);
    assert.deepEqual(readdirSync(shared), [], "リンクの先に書かない");
  });
  if (platform() === "win32") return;
  withTemp((dir) => {
    const { dest, run, save } = updatable(dir);
    const shared = join(dir, "shared.json");
    const link = join(dest, ".claude/settings.json");
    rmSync(link);
    symlinkSync(shared, link);
    for (const [text, status] of [
      ["{}", 1],
      // わざと変えた値だけなら、足すものは無い
      ['{ "permissions": { "allow": "わざと変えた値" } }', 0],
      ['{ "permissions": { "allow": ["Bash(a)"] } }', 0],
    ] as const) {
      writeFileSync(shared, text);
      save();
      const r = run("--update");
      assert.equal(r.status, status, r.stdout + r.stderr);
      assert.equal(/手で足してください:\n\s+permissions\.allow: Bash\(a\)\n/.test(r.stdout), status === 1);
      assert.equal(readFileSync(shared, "utf8"), text, "リンクの先に書かない");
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
    assert.match(r.stdout, /書けない場所[^\n]*\n(?:.*\n)*?\s+kit\/run\.mjs/);
    assert.ok(existsSync(join(dest, ".githooks/pre-commit")), "ほかのファイルは書く");
  });
});

test("コピー先の Project の owner が GitHub の名前の形でなければ、Issue のテンプレートに入れない", () => {
  withTemp((dest) => {
    writeFileSync(join(dest, "kit.config.json"), JSON.stringify({ project: { owner: 'x"]\nbody: [', number: 2 } }));
    exportTo(dest, "--preset", "github");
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

test("kit.config.json のひな形と .kit-version（写した元のコミットと、選んだプリセット）を書く", () => {
  withTemp((dest) => {
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    assert.match(readFileSync(join(dest, ".kit-version"), "utf8"), new RegExp(`^${head}(?:-dirty)?\\npresets:\\n$`));
    const config: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.ok(isRecord(config) && "commands" in config, "ひな形を書く");
    assert.ok(!("project" in config), "GitHub を選ばなければ Project の項目は無い");
    assert.doesNotMatch(r.stdout, /project\.owner/);
  });
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "github");
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(dest, ".kit-version"), "utf8"), /\npresets: github\n$/);
    const config: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.ok(isRecord(config) && "project" in config && "commands" in config, "中核のひな形に GitHub の断片を重ねる");
    assert.match(r.stdout, /kit\.config\.json の埋める項目: .*project\.owner/);
  });
});

test("コピー先にすでにあるファイルは、上書きせずに知らせる", () => {
  withTemp((dest) => {
    mkdirSync(join(dest, "kit"), { recursive: true });
    writeFileSync(join(dest, "kit/run.mjs"), "// コピー先で直したもの\n");
    writeFileSync(join(dest, "kit.config.json"), "{}\n");
    const r = exportTo(dest);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dest, "kit/run.mjs"), "utf8"), "// コピー先で直したもの\n");
    assert.equal(readFileSync(join(dest, "kit.config.json"), "utf8"), "{}\n");
    assert.match(r.stdout, /上書きしなかった[^\n]*\n(?:.*\n)*?\s+kit\/run\.mjs/);
    assert.match(r.stdout, /\s+kit\.config\.json/);
    assert.equal(exportTo(join(dest, "無い")).status, 1, "コピー先が無ければ止まる");
    assert.equal(exportTo(dest, "--preset", "無い").status, 1, "無いプリセットは止まる");
  });
});

test("--diff は、コピー先で変えたファイル・無いファイル・足りない規則を出し、同じファイルは出さない", () => {
  withTemp((dest) => {
    exportTo(dest);
    writeFileSync(join(dest, "kit/run.mjs"), `${readFileSync(join(dest, "kit/run.mjs"), "utf8")}// 足した行\n`);
    rmSync(join(dest, ".githooks/pre-commit"));
    writeFileSync(join(dest, ".claude/settings.json"), "{}\n");
    const r = exportTo(dest, "--diff");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kit\/run\.mjs[^\n]*\n(?:.*\n)*?-\/\/ 足した行/);
    assert.match(r.stdout, /無い: \.githooks\/pre-commit/);
    assert.match(r.stdout, /\.claude\/settings\.json[^\n]*\n(?:.*\n)*?\s+permissions\.deny: Bash\(git commit -n\*\)/);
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

test("書き出した先（git のリポジトリ）で、AGENTS.md のひな形のまま文書の検査（kit/check-docs.mjs）が通る（中核だけでも、github・upkeep・explain を足しても）", () => {
  for (const args of [
    [],
    ["--preset", "github"],
    ["--preset", "github", "--preset", "upkeep"],
    ["--preset", "github", "--preset", "explain"],
    ["--preset", "github", "--preset", "sandbox"],
  ])
    withTemp((dest) => {
      execFileSync("git", ["init", "-q"], { cwd: dest });
      const r = exportTo(dest, ...args);
      assert.equal(r.status, 0, r.stderr);
      const config: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
      assert.ok(isRecord(config) && isRecord(config["docs"]));
      const github = args.includes("github");
      writeFileSync(
        join(dest, "kit.config.json"),
        JSON.stringify({
          ...config,
          ...(github ? { project: { owner: "o", number: 1 } } : {}),
          commands: { install: "true", check: "true", test: "true", secrets: "true" },
          dependencyFiles: ["deps.txt"],
          docs: { ...config["docs"], rules: "docs/rules.md" },
          bypass: { extensions: [".txt"], patterns: [{ pattern: "skip-this", why: "例" }] },
        }),
      );
      assert.equal(
        existsSync(join(dest, "docs/dev-process.md")),
        github,
        "開発の進め方の文書は GitHub の流れと一緒に写す",
      );
      mkdirSync(join(dest, "docs"), { recursive: true });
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
  for (const create of ["x", { "a.json": 1 }]) {
    const wrong = parseManifest({ core: { files: ["a"], create }, presets: {} });
    assert.ok("problems" in wrong && wrong.problems[0]?.startsWith("core.create"), JSON.stringify(wrong));
  }
  const list = parseManifest({
    core: { files: ["a"], create: { "a.json": [], "b.json": {}, "c.json": "c" } },
    presets: {},
  });
  assert.ok("manifest" in list, JSON.stringify(list));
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

test(".kit-version は、写した元のコミット（-dirty を含む）と選んだプリセットを書き、プリセットの行が無い古い形も読む", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  for (const version of [commit, `${commit}-dirty`]) {
    for (const presets of [[], ["node", "x"]]) {
      const text = formatKitVersion(version, presets);
      assert.equal(text, `${version}\npresets:${presets.map((p) => ` ${p}`).join("")}\n`);
      assert.deepEqual(parseKitVersion(text), { version, commit, presets });
      // Windows のエディタで保存した（改行が CRLF の）もの
      assert.deepEqual(parseKitVersion(text.replaceAll("\n", "\r\n")), { version, commit, presets });
    }
  }
  assert.deepEqual(parseKitVersion(`${commit}\n`), { version: commit, commit, presets: null });
  for (const text of ["main\npresets: node\n", `${commit}x\n`, `x${commit}\n`])
    assert.equal(parseKitVersion(text), null);
});

test("Issue のテンプレートの projects は、コピー先の Project にする（分からなければ消す）", () => {
  const text = 'name: a\nprojects: ["me/2"]\nbody:\n';
  assert.equal(issueTemplateProject(text, { owner: "you", number: 5 }), 'name: a\nprojects: ["you/5"]\nbody:\n');
  assert.equal(issueTemplateProject(text, null), "name: a\nbody:\n");
  assert.equal(issueTemplateProject("name: a\n", null), "name: a\n");
});

test("Node のプリセットで書き出した先でも、依存を入れる手順と npm install・npm ci は allowScripts に載っていないスクリプトを動かさずに止める", () => {
  withTemp((dest) => {
    const r = exportTo(dest, "--preset", "node");
    assert.equal(r.status, 0, r.stderr);
    const written: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.ok(isRecord(written) && isRecord(written["commands"]) && isRecord(written["mutation"]));
    assert.equal(written["commands"]["install"], "node kit/npm-install.mjs");
    const command = written["mutation"]["command"];
    assert.ok(
      typeof command === "string" && existsSync(join(dest, command.replace("node ", ""))),
      "変異のコマンドも写す",
    );
    // 止める振る舞いは test/npm-install.test.ts が本物の npm で確かめる。書き出した先の手順のファイルと、npm install・npm ci が
    // 読む .npmrc が同じなら、同じ守りになる
    for (const file of ["kit/npm-install.mjs", "kit/npm.ts", ".npmrc"]) {
      assert.equal(readFileSync(join(dest, file), "utf8"), read(file), `${file} を同じ中身で写す`);
    }
  });
});

/** kit.config.json の securityReviewPaths（文字列の配列でなければ空） */
const reviewPaths = (text: string): string[] => {
  const config: unknown = JSON.parse(text);
  const paths = typeof config === "object" && config !== null && "securityReviewPaths" in config;
  const value: unknown = paths ? config.securityReviewPaths : [];
  return Array.isArray(value) ? value.filter((p) => typeof p === "string") : [];
};

test("このリポジトリと、書き出した先（中核のひな形と Node のプリセット）では、AI エージェントへの指示（AGENTS.md）と手順（.agents/skills/）を変えた PR で セキュリティの審査も行う", () => {
  const changed = ["AGENTS.md", ".agents/skills/pr-merge/SKILL.md", ".agents/skills/pr-merge/agents/openai.yaml"];
  assert.deepEqual(securityReviewFiles(changed, reviewPaths(read("kit.config.json"))), changed, "このリポジトリ");
  for (const args of [[], ["--preset", "node"]]) {
    withTemp((dest) => {
      assert.equal(exportTo(dest, ...args).status, 0);
      const exported = reviewPaths(readFileSync(join(dest, "kit.config.json"), "utf8"));
      assert.deepEqual(securityReviewFiles(changed, exported), changed, `書き出した先 ${args.join(" ")}`);
    });
  }
});

test("このリポジトリと、Node のプリセットで書き出した先では、.npmrc を変えた PR で セキュリティの審査も行う", () => {
  assert.deepEqual(securityReviewFiles([".npmrc"], reviewPaths(read("kit.config.json"))), [".npmrc"], "このリポジトリ");
  withTemp((dest) => {
    assert.equal(exportTo(dest, "--preset", "node").status, 0);
    const exported = reviewPaths(readFileSync(join(dest, "kit.config.json"), "utf8"));
    assert.deepEqual(securityReviewFiles([".npmrc"], exported), [".npmrc"], "書き出した先（ひな形）");
  });
});

for (const preset of [
  ["--preset", "github"],
  ["--preset", "node", "--preset", "github"],
]) {
  const node = preset.includes("node");
  test(`書き出した CI で移植先の必須検査を起動できる（${node ? "node と github" : "github"}）`, () => {
    withTemp((dest) => {
      const result = exportTo(dest, ...preset);
      assert.equal(result.status, 0, result.stderr);
      const workflow = readFileSync(join(dest, ".github/workflows/ci.yml"), "utf8");
      const path = join(dest, "kit.config.json");
      const config: unknown = JSON.parse(readFileSync(path, "utf8"));
      assert.ok(isRecord(config) && isRecord(config["commands"]));
      const commands = config["commands"];
      assert.equal(commands["decisions"], "node kit/analyze-mutation.mjs --all");
      const steps = ["Install dependencies", "Check code and tests", "Check secrets", "Measure decisions"];
      const checks = workflow.split("\n  audit:")[0] ?? "";
      assert.match(checks, /\n  ci:\n/);
      assert.match(checks, /\n  decisions:\n/);
      const runs = [...checks.matchAll(/- name: (.+)\n +run: (.+)/g)];
      assert.deepEqual(
        runs.map((m) => m[1]),
        steps,
      );
      const prepare = (fail: boolean) =>
        writeFileSync(
          path,
          JSON.stringify({
            ...config,
            project: { owner: "example", number: 1 },
            commands: {
              ...commands,
              install: "node probe.mjs install",
              ...(node ? { ciInstall: "node probe.mjs ciInstall" } : {}),
              check: "node probe.mjs check",
              secrets: "node probe.mjs secrets",
              test: "node --test",
              ...(fail ? { decisions: "node probe.mjs fail" } : {}),
            },
            docs: { rules: "rules.md", devProcess: "docs/dev-process.md", shared: ["docs"] },
            mutation: { paths: ["src/"], extensions: [".js"], command: "node measure.mjs" },
            dependencyFiles: ["lock"],
            bypass: { extensions: [".js"], patterns: [{ pattern: "ignore", why: "抑止" }] },
          }),
        );
      // Node 版の ciInstall の代役は、npm ci と同じく node_modules にファイルを作る（git が無視しなければ、計測が止まる）
      writeFileSync(
        join(dest, "probe.mjs"),
        [
          'import { mkdirSync, writeFileSync } from "node:fs";',
          "const [name] = process.argv.slice(2);",
          "console.log(name);",
          'if (name === "fail") process.exit(7);',
          'if (name === "ciInstall") {',
          '  mkdirSync("node_modules/dep", { recursive: true });',
          '  writeFileSync("node_modules/dep/index.js", "");',
          "}",
        ].join("\n"),
      );
      write(dest, "src/rule.js", "export const valid = n => n > 0;");
      write(dest, "measure.mjs", 'if (process.argv[2] !== "src/rule.js:1-1") process.exit(1);');
      prepare(false);
      gitIn(dest, "init", "-q");
      gitIn(dest, "add", ".");
      gitIn(dest, "commit", "-qm", "最小の移植先");
      const run = (line: string) => spawnSync(line, { cwd: dest, shell: true, encoding: "utf8" });
      const outputs = runs.map((m) => {
        const r = run(m[2] ?? "");
        assert.equal(r.status, 0, r.stderr);
        return r.stdout.trim();
      });
      assert.deepEqual(outputs.slice(0, 3), [node ? "ciInstall" : "install", "check", "secrets"]);
      assert.match(outputs[3] ?? "", /計測完了/);
      prepare(true);
      assert.equal(run(runs[3]?.[2] ?? "").status, 7);
    });
  });
}

for (const args of [[], ["--preset", "node"], ["--preset", "github"]]) {
  const edition = args[1] ?? "中核";
  const hooks = ".codex/hooks.json";
  test(`${edition} の新規導入で Codex のフックと既存のガードを審査する`, () => {
    withTemp((dest) => {
      const result = exportTo(dest, ...args);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(existsSync(join(dest, hooks)));
      const paths = reviewPaths(readFileSync(join(dest, "kit.config.json"), "utf8"));
      const guards = [hooks, ".claude/settings.json", ".githooks/pre-commit", "kit/run.mjs", "AGENTS.md"];
      if (args.includes("github")) guards.push(".githooks/pre-push", ".github/workflows/ci.yml", "kit/merge.mjs");
      assert.deepEqual(securityReviewFiles(guards, paths), guards);
    });
  });

  test(`${edition} の旧版を更新すると Codex の審査指定の不足を知らせ、移植先の設定を保つ`, () => {
    withTemp((dir) => {
      const parsed = parseManifest(json("kit/manifest.json"));
      assert.ok("manifest" in parsed);
      const { manifest } = parsed;
      const { src, commit, runAt } = kitSource(dir, manifest);
      for (const file of ["settings.json", "gitignore.template", "oxlintrc.template.json", "kit.config.template.json"])
        write(src, "kit/node/" + file, read("kit/node/" + file));
      write(src, hooks, read(hooks));
      for (const file of ["kit/agents.template.md", "kit/github/agents.template.md"]) write(src, file, read(file));
      // 旧版のひな形（中核と、選んだプリセットのもの）は .codex/ を審査しない。ひな形は重ねるので、どちらからも外す
      const withoutCodex = (value: unknown) => {
        assert.ok(isRecord(value));
        return { ...value, securityReviewPaths: reviewPaths(JSON.stringify(value)).filter((p) => p !== ".codex/") };
      };
      const template = "kit/node/kit.config.template.json";
      manifest.core.create["kit.config.json"] = withoutCodex(manifest.core.create["kit.config.json"]);
      write(src, "kit/manifest.json", JSON.stringify(manifest));
      write(src, template, JSON.stringify(withoutCodex(json(template))));
      commit("旧版");
      const dest = join(dir, "dest");
      mkdirSync(dest);
      gitIn(dest, "init", "-q");
      const first = runAt(dest, ...args);
      assert.equal(first.status, 0, first.stderr);
      const old = withoutCodex(JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8")));
      assert.ok(!readFileSync(join(dest, "kit.config.json"), "utf8").includes(".codex/"), "旧版のひな形を書いた");
      const custom = JSON.stringify({ ...old, securityReviewPaths: [...old.securityReviewPaths, "private/"] });
      write(dest, "kit.config.json", custom);
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "-qm", "独自の審査対象を追加");
      write(src, "kit/manifest.json", read("kit/manifest.json"));
      write(src, template, read(template));
      commit("新版");
      const result = runAt(dest, "--update");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /securityReviewPaths[^\n]*\n\s+\.codex\//);
      assert.equal(readFileSync(join(dest, "kit.config.json"), "utf8"), custom);
    });
  });
}

/** GitHub の流れのファイル（github を選んだときだけ写す） */
const GITHUB_FILES = [
  ".github/workflows/ci.yml",
  ".github/pull_request_template.md",
  ".github/ISSUE_TEMPLATE/task.yml",
  ".githooks/pre-push",
  ".agents/skills/issue-run/SKILL.md",
  ".agents/skills/pr-merge/SKILL.md",
  ".claude/agents/reviewer.md",
  ".claude/skills",
  "kit/merge.mjs",
  "kit/verify.mjs",
  "docs/dev-process.md",
];
/** Node のプリセットのファイル */
const NODE_FILES = ["kit/npm.ts", "kit/npm-install.mjs", "kit/node/mutate.mjs", ".npmrc", "biome.json"];
/** node と github を両方選んだときだけ写すファイル（npm の依存を GitHub で更新する設定） */
const NODE_WITH_GITHUB = [".github/dependabot.yml"];
/** 選ばない任意のプリセット（upkeep・explain）のファイル */
const OPTIONAL_FILES = ["kit/metrics.mjs", "docs/upkeep.md", ".agents/skills/explain-changes/SKILL.md"];

/** 最小の例。files はテストが通る中身、broken はわざと失敗させる中身（組ごとに別々に確かめる）、command は検査のコマンド */
type Example = {
  files: Record<string, string>;
  broken: Record<string, string>[];
  command: string;
  extensions: string[];
  /** 本体・テスト・依存の一覧のファイル（kit.config.json の mutation・regressionTests・dependencyFiles に書く） */
  source: string;
  testFile: string;
  dependency: string;
};
const PYTHON: Example = {
  files: {
    "app.py": "def add(a, b):\n    return a + b\n",
    "test_app.py":
      "import unittest\n\nfrom app import add\n\n\nclass AddTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(1, 2), 3)\n",
    "requirements.txt": "",
    ".gitignore": "__pycache__/\n.claude/settings.local.json\n",
  },
  // Python は大きさと時刻が同じなら古いバイトコードを使うので、大きさを変える
  broken: [{ "app.py": "def add(a, b):\n    return a + b + 1\n" }],
  command: "python3 -m unittest",
  extensions: [".py"],
  source: "app.py",
  testFile: "test_app.py",
  dependency: "requirements.txt",
};
// 依存を入れずに動くように、テストは node:assert だけを使う（node --test は、外側のテストの実行から
// NODE_TEST_CONTEXT を受け継ぐと、失敗しても終了コード 0 で親へ報告するため使わない）
const NODE: Example = {
  files: {
    "package.json": '{ "name": "example", "private": true, "type": "module" }\n',
    "add.js": "export const add = (a, b) => a + b;\n",
    "add.test.js":
      'import assert from "node:assert/strict";\nimport { add } from "./add.js";\n\nassert.equal(add(1, 2), 3);\n',
  },
  broken: [{ "add.js": "export const add = (a, b) => a - b;\n" }],
  command: "node add.test.js",
  extensions: [".js"],
  source: "add.js",
  testFile: "add.test.js",
  dependency: "package.json",
};
// Python と Shell の混在。検査は両方を 1 回ずつ動かし、どちらの失敗も別々に止まる
const PYTHON_SHELL: Example = {
  ...PYTHON,
  files: {
    ...PYTHON.files,
    "backup.sh": "backup_name() { printf '%s.bak\\n' \"$1\"; }\n",
    "test_backup.sh": '. ./backup.sh\n[ "$(backup_name a)" = a.bak ] || { echo "backup_name" >&2; exit 1; }\n',
  },
  broken: [...PYTHON.broken, { "backup.sh": "backup_name() { printf '%s.old\\n' \"$1\"; }\n" }],
  command: "python3 -m unittest && sh test_backup.sh",
  extensions: [".py", ".sh"],
};

/** 書き出した例の kit.config.json を、例の検査のコマンドで埋める（ほかの項目はひな形のまま） */
const fillConfig = (dir: string, example: Example) => {
  const config: unknown = JSON.parse(readFileSync(join(dir, "kit.config.json"), "utf8"));
  assert.ok(isRecord(config) && isRecord(config["docs"]));
  const { source, testFile } = example;
  const filled = {
    ...config,
    ...("project" in config ? { project: { owner: "example", number: 1 } } : {}),
    commands: {
      ...(isRecord(config["commands"]) ? config["commands"] : {}),
      install: "git --version",
      fast: example.command,
      check: example.command,
      test: example.command,
      secrets: "git --version",
    },
    dependencyFiles: [example.dependency],
    docs: { ...config["docs"], rules: "docs/rules.md" },
    // node のひな形は src/ と test/ を指すので、例のファイルに合わせる
    ...(isRecord(config["mutation"])
      ? { mutation: { ...config["mutation"], paths: [source], extensions: example.extensions } }
      : {}),
    ...("regressionTests" in config
      ? { regressionTests: [{ paths: [testFile], extensions: example.extensions, command: example.command }] }
      : {}),
    bypass: { extensions: example.extensions, patterns: [{ pattern: "noqa", why: "lint の抑止コメント" }] },
  };
  writeFileSync(join(dir, "kit.config.json"), `${JSON.stringify(filled, null, 2)}\n`);
  write(dir, "docs/rules.md", "# 業務ルール\n");
};

for (const [example, branch] of [
  [NODE, "main"],
  [PYTHON_SHELL, "master"],
] as const) {
  test(`${example.command} の既存環境（${branch}）へ中核を追加し、書き出しが Git のフックの場所を向け、再導入・更新の後もアプリと設定とフックの場所を保ち、コミットごとに検査を 1 回だけ動かし、どの失敗でもコミットを止める`, () => {
    withTemp((dir) => {
      const dest = join(dir, "existing");
      mkdirSync(dest);
      gitIn(dest, "init", "-q", "-b", branch);
      for (const [file, text] of Object.entries(example.files)) write(dest, file, text);
      write(dest, "AGENTS.md", "# 移植先の手順\n");
      write(dest, ".claude/settings.json", JSON.stringify({ permissions: { deny: ["Bash(private *)"] } }));
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "-qm", "導入前");
      const exported = exportTo(dest);
      assert.equal(exported.status, 0, exported.stdout + exported.stderr);
      // AI エージェントのフックは core.hooksPath を変えるコマンドを止めるので、書き出しが向け、戻し方を出す
      assert.match(
        exported.stdout,
        /core\.hooksPath を 未設定 から \.githooks に変えました（戻すときは git config --unset core\.hooksPath）/,
      );
      assert.equal(gitIn(dest, "config", "core.hooksPath"), ".githooks");
      fillConfig(dest, example);
      // コミット前の検査が動いた回数を、移植先の外に記録する
      const runs = join(dir, "runs.log");
      const config: unknown = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
      assert.ok(isRecord(config) && isRecord(config["commands"]));
      const fast = `echo fast >> "${runs}" && ${example.command}`;
      write(
        dest,
        "kit.config.json",
        `${JSON.stringify({ ...config, commands: { ...config["commands"], fast } }, null, 2)}\n`,
      );
      const count = () => (existsSync(runs) ? readFileSync(runs, "utf8").split("\n").filter(Boolean).length : 0);
      // 同じ場所を絶対パスで指していれば、向け直さない
      gitIn(dest, "config", "core.hooksPath", join(dest, ".githooks"));
      for (const stage of ["導入", "再導入", "更新"]) {
        if (stage !== "導入") {
          const again = exportTo(dest, ...(stage === "更新" ? ["--update"] : []));
          assert.equal(again.status, 0, again.stdout + again.stderr);
          assert.doesNotMatch(again.stdout, /core\.hooksPath/, "向いていれば変えない");
          if (stage === "再導入")
            assert.equal(gitIn(dest, "status", "--porcelain"), "", "同じ版の書き出しは何も変えない");
        }
        assert.equal(gitIn(dest, "config", "core.hooksPath"), join(dest, ".githooks"));
        assert.equal(gitIn(dest, "branch", "--show-current"), branch);
        const report = spawnSync("node", ["kit/doctor.mjs"], { cwd: dest, encoding: "utf8" });
        assert.equal(report.status, 0, report.stdout + report.stderr);
        assert.equal(readFileSync(join(dest, "AGENTS.md"), "utf8"), "# 移植先の手順\n");
        assert.ok(permissionsOf(dest, "deny").includes("Bash(private *)"));
        for (const [file, text] of Object.entries(example.files))
          assert.equal(readFileSync(join(dest, file), "utf8"), text);
        for (const broken of example.broken) {
          for (const [file, text] of Object.entries(broken)) write(dest, file, text);
          gitIn(dest, "add", "-A");
          const failed = spawnSync(
            "git",
            ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", stage],
            { cwd: dest },
          );
          assert.notEqual(failed.status, 0, `${stage}: ${Object.keys(broken).join("、")} の失敗でコミットを止める`);
          for (const file of Object.keys(broken)) write(dest, file, example.files[file] ?? "");
        }
        gitIn(dest, "add", "-A");
        const before = count();
        gitIn(dest, "commit", "--allow-empty", "-qm", stage);
        assert.equal(count(), before + 1, `${stage}: コミットごとに検査を 1 回だけ動かす`);
      }
    });
  });
}

for (const [label, example, presets] of [
  ["Python 検査だけ", PYTHON, []],
  ["Python＋github", PYTHON, ["github"]],
  ["Node 検査だけ", NODE, ["node"]],
  ["Node＋github", NODE, ["node", "github"]],
] as const) {
  const github = presets.some((p) => p === "github");
  const node = presets.some((p) => p === "node");
  test(`${label}: 書き出し、直後の --diff に違いが無く、検査とコミット前のフックがテストの成否で通る・止まり、選んでいないプリセットのファイルが無く、--update で選んだプリセットとコピー先の設定が残る`, () => {
    withTemp((dir) => {
      const dest = join(dir, "project");
      mkdirSync(dest);
      for (const [file, text] of Object.entries(example.files)) write(dest, file, text);
      gitIn(dest, "init", "-q");
      const args = presets.flatMap((p) => ["--preset", p]);
      const r = exportTo(dest, ...args);
      assert.equal(r.status, 0, r.stderr);
      const exists = (file: string) =>
        existsSync(join(dest, file)) || lstatSync(join(dest, file), { throwIfNoEntry: false });
      const absent = [
        ...(github ? [] : GITHUB_FILES),
        ...(node ? [] : NODE_FILES),
        ...(github && node ? [] : NODE_WITH_GITHUB),
        ...OPTIONAL_FILES,
      ];
      const present = [
        ...(github ? GITHUB_FILES : []),
        ...(node ? NODE_FILES : []),
        ...(github && node ? NODE_WITH_GITHUB : []),
      ];
      assert.deepEqual(absent.filter(exists), [], "選んでいないプリセットのファイルは無い");
      assert.deepEqual(
        present.filter((file) => !exists(file)),
        [],
        "選んだプリセットのファイルはある",
      );
      const template = github ? "kit/github/agents.template.md" : "kit/agents.template.md";
      assert.equal(readFileSync(join(dest, "AGENTS.md"), "utf8"), read(template), "AGENTS.md のひな形");

      const diff = exportTo(dest, ...args, "--diff");
      assert.equal(diff.status, 0, diff.stderr);
      assert.doesNotMatch(diff.stdout, /違う:|無い:|規則がありません/, diff.stdout);

      fillConfig(dest, example);
      assert.equal(gitIn(dest, "config", "core.hooksPath"), ".githooks", "書き出しが Git のフックの場所を向ける");
      const run = (...a: string[]) => spawnSync("node", a, { cwd: dest, encoding: "utf8" });
      const fast = run("kit/run.mjs", "fast");
      assert.equal(fast.status, 0, fast.stdout + fast.stderr);
      const commit = () =>
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x"], {
          cwd: dest,
          encoding: "utf8",
        });
      gitIn(dest, "add", "-A");
      const passed = commit();
      assert.equal(passed.status, 0, passed.stdout + passed.stderr);
      const docs = run("kit/check-docs.mjs");
      assert.equal(docs.status, 0, docs.stdout + docs.stderr);

      // テストをわざと失敗させる
      for (const broken of example.broken) {
        for (const [file, text] of Object.entries(broken)) write(dest, file, text);
        assert.notEqual(run("kit/run.mjs", "fast").status, 0, "検査のコマンドが止まる");
        gitIn(dest, "add", "-A");
        assert.notEqual(commit().status, 0, "コミット前のフックが止まる");
        for (const file of Object.keys(broken)) write(dest, file, example.files[file] ?? "");
      }

      if (!github) {
        // PATH には git と node だけを置く（gh が無くても、GitHub の流れを選ばなければ必須の不足にしない）
        const bin = join(dir, "bin");
        mkdirSync(bin);
        for (const name of ["git", "node"])
          symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), join(bin, name));
        const doctor = spawnSync("node", ["kit/doctor.mjs"], { cwd: dest, encoding: "utf8", env: { PATH: bin } });
        assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
        assert.doesNotMatch(doctor.stdout, /設定不足|参照切れ|Item added to project/);
      }

      // コピー先の設定を変えてコミットし、今の版へ --update する
      const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
      assert.ok(isRecord(settings) && isRecord(settings["permissions"]));
      const deny: unknown = settings["permissions"]["deny"];
      assert.ok(Array.isArray(deny));
      const rule = "Bash(example-deploy *)";
      const own = {
        ...settings,
        permissions: { ...settings["permissions"], deny: [...deny.map(String), rule] },
      };
      write(dest, ".claude/settings.json", `${JSON.stringify(own, null, 2)}\n`);
      const config = readFileSync(join(dest, "kit.config.json"), "utf8");
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "-qm", "設定を変えた");
      const version = readFileSync(join(dest, ".kit-version"), "utf8");
      const updated = exportTo(dest, "--update");
      assert.equal(updated.status, 0, updated.stdout + updated.stderr);
      assert.equal(
        readFileSync(join(dest, ".kit-version"), "utf8").split("\n")[1],
        version.split("\n")[1],
        "プリセット",
      );
      assert.equal(readFileSync(join(dest, "kit.config.json"), "utf8"), config, "コピー先の kit.config.json");
      assert.ok(permissionsOf(dest, "deny").includes(rule), "コピー先で足した規則");
      assert.deepEqual(absent.filter(exists), [], "--update も、選んでいないプリセットのファイルを写さない");
    });
  });
}

test("Node の最小例で node と github を一緒に選ぶと、kit.config.json のひな形は両方の断片を持つ（node だけなら GitHub の項目は無い）", () => {
  const configOf = (...args: string[]) => {
    let config: unknown;
    withTemp((dest) => {
      write(dest, "package.json", '{ "name": "example", "private": true }\n');
      const r = exportTo(dest, ...args);
      assert.equal(r.status, 0, r.stderr);
      config = JSON.parse(readFileSync(join(dest, "kit.config.json"), "utf8"));
    });
    assert.ok(isRecord(config) && isRecord(config["commands"]) && isRecord(config["docs"]));
    return { config, commands: config["commands"], docs: config["docs"], paths: reviewPaths(JSON.stringify(config)) };
  };
  const node = configOf("--preset", "node");
  assert.equal(node.commands["install"], "node kit/npm-install.mjs");
  assert.ok(!("project" in node.config) && !("devProcess" in node.docs));
  assert.ok(!node.paths.includes(".github/"));
  const both = configOf("--preset", "github", "--preset", "node");
  assert.equal(both.commands["install"], "node kit/npm-install.mjs", "node の断片");
  assert.ok(isRecord(both.config["mutation"]), "node の断片");
  assert.deepEqual(both.config["project"], { owner: "", number: 0 }, "github の断片");
  assert.equal(both.docs["devProcess"], "docs/dev-process.md", "github の断片");
  for (const path of [".github/", ".npmrc", "kit/", ".codex/"])
    assert.ok(both.paths.includes(path), `審査の対象に ${path}`);
});

/** 中核（core/ と、kit.config.json・AGENTS.md のひな形）と、github（gh/ と、その規則・ひな形の断片）、github を要る extra の元 */
const githubSource = (withGithub = true) => {
  const core = {
    files: ["core/", ...(withGithub ? [] : ["gh/"])],
    settings: "kit/settings.core.json",
    create: {
      // 旧版（github が無い）では、GitHub の流れの審査の対象も中核のひな形にあった
      "kit.config.json": {
        commands: { check: "" },
        securityReviewPaths: ["kit/", ...(withGithub ? [] : [".github/"])],
      },
      "AGENTS.md": "core/agents.md",
    },
  };
  const github = {
    description: "GitHub",
    files: ["gh/"],
    settings: "kit/gh.json",
    create: {
      "kit.config.json": { project: { owner: "", number: 0 }, securityReviewPaths: [".github/"] },
      "AGENTS.md": "gh/agents.md",
    },
  };
  const extra = { description: "extra", files: ["extra/"], requires: ["github"] };
  return { core, presets: withGithub ? { github, extra } : {} };
};

test("--update は、選んだプリセット・コピー先で変えた kit.config.json・.claude/settings.json に足した規則を残す（検査だけでも github 付きでも）", () => {
  for (const presets of [[], ["github"]])
    withTemp((dir) => {
      const { src, commit, runAt } = kitSource(dir, githubSource());
      write(src, "kit/gh.json", JSON.stringify({ permissions: { allow: ["Bash(gh pr view *)"] } }));
      for (const file of ["core/a.md", "core/agents.md", "gh/a.md", "gh/agents.md", "extra/a.md"])
        write(src, file, "1\n");
      commit("1");
      const dest = join(dir, "dest");
      mkdirSync(dest);
      gitIn(dest, "init", "-q");
      assert.equal(runAt(dest, ...presets.flatMap((p) => ["--preset", p])).status, 0);
      const config = JSON.stringify({
        commands: { check: "python3 -m unittest" },
        securityReviewPaths: presets.length ? ["kit/", ".github/"] : ["kit/"],
        ...(presets.length ? { project: { owner: "you", number: 5 } } : {}),
      });
      write(dest, "kit.config.json", config);
      const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
      assert.ok(isRecord(settings) && isRecord(settings["permissions"]));
      const own = { ...settings, permissions: { ...settings["permissions"], deny: ["Bash(rm -rf *)"] } };
      write(dest, ".claude/settings.json", JSON.stringify(own));
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "-qm", "埋めた");
      for (const file of ["core/a.md", "gh/a.md"]) write(src, file, "2\n");
      write(src, "kit/settings.core.json", JSON.stringify({ permissions: { allow: ["Bash(a)", "Bash(b)"] } }));
      commit("2");

      const r = runAt(dest, "--update");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(
        readFileSync(join(dest, ".kit-version"), "utf8"),
        new RegExp(`\\npresets:${presets.map((p) => ` ${p}`).join("")}\\n$`),
      );
      assert.equal(readFileSync(join(dest, "kit.config.json"), "utf8"), config, "コピー先の設定を書き換えない");
      assert.equal(readFileSync(join(dest, "core/a.md"), "utf8"), "2\n");
      assert.equal(
        existsSync(join(dest, "gh/a.md")) && readFileSync(join(dest, "gh/a.md"), "utf8"),
        presets.length ? "2\n" : false,
      );
      const allow = permissionsOf(dest, "allow");
      assert.deepEqual(permissionsOf(dest, "deny"), ["Bash(rm -rf *)"], "足した規則を残す");
      assert.ok(allow.includes("Bash(b)"), "今の版の中核の規則を足す");
      assert.equal(allow.includes("Bash(gh pr view *)"), presets.length > 0, "github の規則は選んだときだけ");
    });
});

test("--update は、中核から外した言語のリマインダーとプラグインの好みを、既存の移植先の Claude と Codex の設定から消さない。新しく入れる先には配らない", () => {
  withTemp((dir) => {
    const core = { files: [".codex/hooks.json", ".claude/hooks/"], settings: "kit/settings.core.json", create: {} };
    const { src, commit, runAt } = kitSource(dir, { core, presets: {} });
    const hook = (name: string) => ({ hooks: [{ type: "command", command: `node .claude/hooks/${name}` }] });
    const codex = { hooks: { PostToolUse: [hook("ja-reminder.mjs")], Stop: [hook("stop-check.mjs")] } };
    write(src, ".codex/hooks.json", JSON.stringify(codex, null, 2));
    for (const name of ["ja-reminder.mjs", "stop-check.mjs"]) write(src, `.claude/hooks/${name}`, "\n");
    const plugins = { "p@m": false };
    write(src, "kit/settings.core.json", JSON.stringify({ enabledPlugins: plugins, ...codex }));
    commit("旧版");
    const dest = join(dir, "dest");
    mkdirSync(dest);
    gitIn(dest, "init", "-q");
    assert.equal(runAt(dest).status, 0);
    assert.deepEqual(hookScripts(dest, ".codex/hooks.json"), ["ja-reminder.mjs", "stop-check.mjs"]);
    gitIn(dest, "add", "-A");
    gitIn(dest, "commit", "-qm", "旧版を入れた");
    write(src, "kit/settings.core.json", JSON.stringify({ hooks: { Stop: [hook("stop-check.mjs")] } }));
    commit("新版");

    const r = runAt(dest, "--update");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const file of [".codex/hooks.json", ".claude/settings.json"])
      assert.deepEqual(hookScripts(dest, file), ["ja-reminder.mjs", "stop-check.mjs"], `${file} の登録を残す`);
    const settings: unknown = JSON.parse(readFileSync(join(dest, ".claude/settings.json"), "utf8"));
    assert.deepEqual(field(settings, "enabledPlugins"), plugins);

    const fresh = join(dir, "fresh");
    mkdirSync(fresh);
    assert.equal(runAt(fresh).status, 0);
    for (const file of [".codex/hooks.json", ".claude/settings.json"])
      assert.deepEqual(hookScripts(fresh, file), ["stop-check.mjs"], `${file} に中核のフックだけ`);
    assert.equal(
      field(JSON.parse(readFileSync(join(fresh, ".claude/settings.json"), "utf8")), "enabledPlugins"),
      undefined,
    );
  });
});

test("--update は、GitHub の流れが中核にあった旧版の書き出し先では github を選んだものとして扱い、記録し、そのファイルを移ったものと挙げずに今の版にする", () => {
  withTemp((dir) => {
    const { src, commit, runAt } = kitSource(dir, githubSource(false));
    for (const file of ["core/a.md", "core/agents.md", "gh/a.md"]) write(src, file, "1\n");
    commit("旧版");
    const dest = join(dir, "dest");
    mkdirSync(dest);
    gitIn(dest, "init", "-q");
    assert.equal(runAt(dest).status, 0);
    assert.equal(readFileSync(join(dest, "gh/a.md"), "utf8"), "1\n");
    gitIn(dest, "add", "-A");
    gitIn(dest, "commit", "-qm", "旧版を入れた");
    write(src, "kit/manifest.json", JSON.stringify(githubSource()));
    write(src, "kit/gh.json", JSON.stringify({ permissions: { allow: ["Bash(gh pr view *)"] } }));
    for (const file of ["gh/a.md", "gh/agents.md"]) write(src, file, "2\n");
    commit("新版");

    const r = runAt(dest, "--update");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /プリセット github を選んだものとして扱い/);
    assert.doesNotMatch(r.stdout, /無くなった|移った/);
    assert.match(readFileSync(join(dest, ".kit-version"), "utf8"), /\npresets: github\n$/);
    assert.equal(readFileSync(join(dest, "gh/a.md"), "utf8"), "2\n", "GitHub のファイルを残し、今の版にする");
    assert.ok(permissionsOf(dest, "allow").includes("Bash(gh pr view *)"), "github の規則を足す");
    assert.ok(!existsSync(join(dest, "extra/a.md")), "ほかのプリセットは選ばない");
  });
});

test("ほかのプリセットが要るプリセット（upkeep・explain は github）を、それなしで選ぶと、理由を出して何も書かずに止まる", () => {
  for (const name of ["upkeep", "explain"])
    withTemp((dest) => {
      const r = exportTo(dest, "--preset", name);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr + r.stdout, new RegExp(`一緒に選んでください: ${name}（github）`));
      assert.deepEqual(readdirSync(dest), []);
    });
});

test("移植先の Git フックは main と master の直接更新を拒否し、作業ブランチを許す", () => {
  withTemp((dest) => {
    assert.equal(exportTo(dest, "--preset", "github").status, 0);
    for (const name of ["main", "master", "chore/work"]) {
      const ref = "refs/heads/" + name;
      const result = spawnSync("sh", [".githooks/pre-push"], {
        cwd: dest,
        input: `refs/heads/work ${"a".repeat(40)} ${ref} ${"b".repeat(40)}\n`,
        encoding: "utf8",
      });
      assert.equal(result.status, name === "chore/work" ? 0 : 1, result.stderr);
    }
  });
});

test("omit は、外したファイル（/ で終わるものは下のファイル全部）と、外したスクリプトを呼ぶフックを除き、権限の規則は外さない", () => {
  const omit = [".github/ISSUE_TEMPLATE/", ".claude/hooks/stop-check.mjs", "permissions.deny: Read(/.env)"];
  assert.ok(isOmitted(omit, ".github/ISSUE_TEMPLATE/task.yml"));
  assert.ok(isOmitted(omit, ".claude/hooks/stop-check.mjs"));
  assert.ok(!isOmitted(omit, ".claude/hooks/merge-gate.mjs"));
  assert.ok(!isOmitted(omit, ".github/ISSUE_TEMPLATE"), "ディレクトリの名前だけでは外さない");
  const core = json("kit/settings.core.json");
  const kept = withoutOmitted(core, omit);
  assert.deepEqual(missingSettings(core, kept), [
    'hooks.Stop: node "${CLAUDE_PROJECT_DIR}/.claude/hooks/stop-check.mjs"',
  ]);
  assert.deepEqual(missingSettings(kept, core), [], "ほかの規則は残す");
  assert.equal(JSON.stringify(withoutOmitted(core, [])), JSON.stringify(core), "omit が空なら変えない");
});

/** dest の JSON のファイル file を、fn で変えて書き直す */
const editJson = (dest: string, file: string, fn: (value: Record<string, unknown>) => Record<string, unknown>) => {
  const value: unknown = JSON.parse(readFileSync(join(dest, file), "utf8"));
  assert.ok(isRecord(value), file);
  write(dest, file, `${JSON.stringify(fn(value), null, 2)}\n`);
};

test("移植先が kit.config.json の omit に記録して外したもの（重複を解消したフックとひな形）は、もう一度の書き出しと --update で戻らず、--diff と診断は足りないものとせずに外したものとして挙げ、1 つにまとめた Git のフックはテストの失敗でコミットを止め続ける。omit が保護を外そうとするか kit.config.json を読めなければ、書き出しは何も書かずに止まり、診断は設定不足にする", () => {
  withTemp((dir) => {
    const dest = join(dir, "existing");
    mkdirSync(dest);
    gitIn(dest, "init", "-q");
    for (const [file, text] of Object.entries(PYTHON.files)) write(dest, file, text);
    // 移植先が前から使う Git のフック（.hooks/）と、終了時にテストを動かす Claude Code のフック、自前の Node の版
    write(dest, ".hooks/pre-commit", "#!/bin/sh\npython3 -m unittest -q\n");
    write(dest, ".nvmrc", "node\n");
    if (platform() !== "win32") chmodSync(join(dest, ".hooks/pre-commit"), 0o755);
    const ownStop = { type: "command", command: "python3 -m unittest -q" };
    write(dest, ".claude/settings.json", JSON.stringify({ hooks: { Stop: [{ hooks: [ownStop] }] } }));
    gitIn(dest, "config", "core.hooksPath", ".hooks");
    gitIn(dest, "add", "-A");
    gitIn(dest, "commit", "-qm", "導入前");
    const original = gitIn(dest, "rev-parse", "HEAD");
    gitIn(dest, "switch", "-q", "-c", "kit-port");
    // 読み取りだけの --diff は Git のフックの場所を変えず、書き出しは .githooks に向けて、戻し方（元の値）を出す
    assert.equal(exportTo(dest, "--diff").status, 0);
    assert.equal(gitIn(dest, "config", "core.hooksPath"), ".hooks");
    const exported = exportTo(dest);
    assert.equal(exported.status, 0, exported.stdout + exported.stderr);
    assert.match(
      exported.stdout,
      /core\.hooksPath を \.hooks から \.githooks に変えました（戻すときは git config core\.hooksPath '\.hooks'）/,
    );
    fillConfig(dest, PYTHON);

    // 承認した計画: Git のフックは kit の .githooks/ に 1 つにまとめ（移植先のテストは commands.fast で 1 回だけ動く）、
    // 終了時の検査（移植先の終了時のフックと同じ工程）・自前の版と重なる .nvmrc・使わない変異計測のひな形を外して記録する
    rmSync(join(dest, ".hooks"), { recursive: true });
    rmSync(join(dest, ".claude/hooks/stop-check.mjs"));
    rmSync(join(dest, "kit.mutants.json"));
    const calls = (hook: unknown) => JSON.stringify(hook).includes("stop-check.mjs");
    const dropStop = (value: Record<string, unknown>) => {
      const hooks = isRecord(value["hooks"]) ? value["hooks"] : {};
      const stop = (Array.isArray(hooks["Stop"]) ? hooks["Stop"] : []).flatMap((group: unknown) => {
        const inner = isRecord(group) && Array.isArray(group["hooks"]) ? group["hooks"].filter((h) => !calls(h)) : [];
        return inner.length ? [{ ...(isRecord(group) ? group : {}), hooks: inner }] : [];
      });
      const { Stop: _, ...others } = hooks;
      return { ...value, hooks: stop.length ? { ...others, Stop: stop } : others };
    };
    editJson(dest, ".claude/settings.json", dropStop);
    editJson(dest, ".codex/hooks.json", dropStop);
    const omit = [".claude/hooks/stop-check.mjs", ".nvmrc", "kit.mutants.json"];
    editJson(dest, "kit.config.json", (config) => ({ ...config, omit }));
    gitIn(dest, "add", "-A");
    gitIn(dest, "commit", "-qm", "重複を整理");
    const settings = readFileSync(join(dest, ".claude/settings.json"), "utf8");
    const clean = () => assert.equal(gitIn(dest, "status", "--porcelain"), "", "移植先は変わらない");

    const diff = exportTo(dest, "--diff");
    assert.equal(diff.status, 0, diff.stderr);
    assert.doesNotMatch(diff.stdout, /違う:|無い:|規則がありません/, diff.stdout);
    assert.match(
      diff.stdout,
      /omit[^\n]*\n\s+\.claude\/hooks\/stop-check\.mjs\n\s+\.nvmrc\n\s+kit\.mutants\.json\n/,
      diff.stdout,
    );

    clean();
    const doctor = spawnSync("node", ["kit/doctor.mjs"], { cwd: dest, encoding: "utf8" });
    assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
    clean();
    assert.match(
      doctor.stdout,
      /実機確認待ち[\s\S]*omit[^\n]*\.claude\/hooks\/stop-check\.mjs、\.nvmrc、kit\.mutants\.json/,
    );

    for (const args of [[], ["--update"]]) {
      const again = exportTo(dest, ...args);
      assert.equal(again.status, 0, again.stdout + again.stderr);
      clean();
      assert.doesNotMatch(again.stdout, /無くなった|上書きしなかった/, "外したものを、消す・違うものとして挙げない");
      for (const file of [".claude/hooks/stop-check.mjs", "kit.mutants.json"])
        assert.ok(!existsSync(join(dest, file)), file);
      assert.equal(readFileSync(join(dest, ".nvmrc"), "utf8"), "node\n", "移植先の .nvmrc を変えない");
      assert.equal(readFileSync(join(dest, ".claude/settings.json"), "utf8"), settings, "外したフックを足さない");
    }

    // kit.config.json が JSON として読めなければ（omit が分からない）、書き出し・--update・--diff は何も書かずに止まる
    const config = readFileSync(join(dest, "kit.config.json"), "utf8");
    write(dest, "kit.config.json", config.replace(/\n}\s*$/, ",\n}\n"));
    gitIn(dest, "commit", "-qam", "壊れた設定", "--no-verify");
    for (const args of [[], ["--update"], ["--diff"]]) {
      const unreadable = exportTo(dest, ...args);
      assert.equal(unreadable.status, 1, unreadable.stdout + unreadable.stderr);
      assert.match(unreadable.stderr, /kit\.config\.json/);
      clean();
      assert.ok(!existsSync(join(dest, ".claude/hooks/stop-check.mjs")), "外したものを写し直さない");
    }
    gitIn(dest, "reset", "-q", "--hard", "HEAD~1");

    // 1 つにまとめた Git のフックが、テストの失敗でコミットを止める（移行前に止めていた失敗を、移行後も止める）
    for (const [file, text] of Object.entries(PYTHON.broken[0] ?? {})) write(dest, file, text);
    gitIn(dest, "add", "-A");
    const failed = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x"], {
      cwd: dest,
      encoding: "utf8",
    });
    assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
    gitIn(dest, "reset", "-q", "--hard");

    // omit が保護（main への直接 push を止める Git のフックを含む .githooks/）を外そうとすれば、書き出しと --update は
    // 何も書かずに止まり、--diff はそれを挙げ、診断は設定不足で 1 で終える
    rmSync(join(dest, ".claude/hooks/ja-reminder.mjs"));
    editJson(dest, "kit.config.json", (config) => ({ ...config, omit: [...omit, ".githooks/"] }));
    gitIn(dest, "add", "-A");
    gitIn(dest, "commit", "-qm", "保護を外す", "--no-verify");
    for (const args of [[], ["--update"]]) {
      const refused = exportTo(dest, ...args);
      assert.equal(refused.status, 1, refused.stdout + refused.stderr);
      assert.match(refused.stderr, /外せない保護[^\n]*\.githooks\//);
      clean();
      assert.ok(
        !existsSync(join(dest, ".claude/hooks/ja-reminder.mjs")),
        "何も書かない（消したファイルも写し直さない）",
      );
    }
    assert.match(exportTo(dest, "--diff").stdout, /外せない保護[^\n]*\n\s+\.githooks\/\n/);
    const guarded = spawnSync("node", ["kit/doctor.mjs"], { cwd: dest, encoding: "utf8" });
    assert.equal(guarded.status, 1, guarded.stdout + guarded.stderr);
    assert.match(guarded.stdout, /設定不足[\s\S]*omit の \.githooks\/（外せない保護/);

    // 移行の取り消し: 作業ブランチから元のブランチに戻し、Git のフックの場所を戻せば、導入前のまま
    gitIn(dest, "switch", "-q", "-");
    gitIn(dest, "config", "core.hooksPath", ".hooks");
    clean();
    assert.equal(gitIn(dest, "rev-parse", "HEAD"), original);
    assert.ok(!existsSync(join(dest, "kit")) && !existsSync(join(dest, "kit.config.json")));
    assert.equal(readFileSync(join(dest, ".hooks/pre-commit"), "utf8"), "#!/bin/sh\npython3 -m unittest -q\n");
  });
});

test("移植先の .githooks/ がまだ有効でなく、kit と違うフック（中身が違う・kit に無い）を含めば、書き出しは core.hooksPath を変えずに、そのファイルを挙げて 1 で終える。すでに .githooks を指していれば、移植先のフックのまま使う", () => {
  withTemp((dir) => {
    const hooksPath = (dest: string) =>
      spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: dest, encoding: "utf8" }).stdout.trim();
    for (const [name, file, active] of [
      ["changed", ".githooks/pre-commit", false],
      ["extra", ".githooks/post-merge", false],
      ["active", ".githooks/pre-commit", true],
    ] as const) {
      const dest = join(dir, name);
      mkdirSync(dest);
      gitIn(dest, "init", "-q");
      write(dest, file, "#!/bin/sh\necho own\n");
      if (active) gitIn(dest, "config", "core.hooksPath", ".githooks");
      gitIn(dest, "add", "-A");
      gitIn(dest, "commit", "--no-verify", "-qm", "導入前");
      const r = exportTo(dest);
      if (active) {
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.doesNotMatch(r.stdout, /core\.hooksPath/);
      } else {
        assert.equal(r.status, 1, r.stdout + r.stderr);
        const listed = r.stdout.split(/kit と違うフックがあります[^\n]*\n/)[1] ?? "";
        assert.equal(listed.split("\n")[0]?.trim(), file, r.stdout);
      }
      assert.equal(hooksPath(dest), active ? ".githooks" : "", name);
      assert.equal(readFileSync(join(dest, file), "utf8"), "#!/bin/sh\necho own\n", "移植先のフックを変えない");
    }
  });
});

test("書き出しは、Git のフックの場所を、本体と設定を共有する worktree・リポジトリの直下でない先・承認済みの別の場所では変えずに理由を出して 1 で終え、git でない先では理由を出すだけにする。git と同じく書いたとおりのパスで比べ、前に書き出した先では設定が無いときだけ向け、--update で手元の変更を合わせたフックは確かめずに有効にしない", () => {
  withTemp((dir) => {
    const hooksPath = (cwd: string) =>
      spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd, encoding: "utf8" }).stdout.trim();
    const repo = (name: string) => {
      const path = join(dir, name);
      mkdirSync(path);
      gitIn(path, "init", "-q");
      write(path, "README.md", "x\n");
      gitIn(path, "add", "-A");
      gitIn(path, "commit", "-qm", "導入前");
      return path;
    };
    const skipped = (r: ReturnType<typeof exportTo>, why: string, status: number) => {
      assert.equal(r.status, status, r.stdout + r.stderr);
      assert.ok(r.stdout.includes(`core.hooksPath を .githooks に向けませんでした（${why}`), r.stdout);
    };

    // リンクされた worktree の git config は本体と共有するので、本体の設定を変えない
    const main = repo("main");
    gitIn(main, "worktree", "add", "-q", join(dir, "wt"));
    skipped(exportTo(join(dir, "wt")), "リンクされた worktree", 1);
    assert.equal(hooksPath(main), "");

    const sub = join(repo("mono"), "packages");
    mkdirSync(sub);
    skipped(exportTo(sub), "コピー先が git のリポジトリの直下ではありません", 1);
    assert.equal(hooksPath(sub), "");

    const plain = join(dir, "plain");
    mkdirSync(plain);
    skipped(exportTo(plain), "コピー先が git のリポジトリではありません", 0);

    // 無いディレクトリを .. で越えるパスは、git と同じく .githooks を指さないとみなして向け直す
    const odd = repo("odd");
    gitIn(odd, "config", "core.hooksPath", "nohooks/../.githooks");
    const first = exportTo(odd);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /nohooks\/\.\.\/\.githooks から \.githooks に変えました/);
    assert.equal(hooksPath(odd), ".githooks");
    gitIn(odd, "add", "-A");
    gitIn(odd, "commit", "--no-verify", "-qm", "導入");

    // 前に書き出した先では、承認した別の場所を変えない。設定が無ければ（clone し直したなど）向ける
    gitIn(odd, "config", "core.hooksPath", ".husky");
    skipped(exportTo(odd), "今は .husky を指しています", 1);
    assert.equal(hooksPath(odd), ".husky");
    gitIn(odd, "config", "--unset", "core.hooksPath");
    assert.equal(exportTo(odd).status, 0);
    assert.equal(hooksPath(odd), ".githooks");

    // --update で手元の変更をぶつからずに合わせたフックは、中身が kit と違うので、確かめずに有効にしない
    gitIn(odd, "config", "--unset", "core.hooksPath");
    write(
      odd,
      ".githooks/pre-commit",
      `${readFileSync(join(odd, ".githooks/pre-commit"), "utf8")}# 移植先で足した行\n`,
    );
    gitIn(odd, "commit", "-qam", "フックを変えた");
    const updated = exportTo(odd, "--update");
    skipped(updated, "移植先の .githooks/ に kit と違うフックがあります", 1);
    assert.match(updated.stdout, /kit と違うフックがあります[^\n]*\n\s+\.githooks\/pre-commit\n/);
    assert.equal(hooksPath(odd), "");
  });
});

test("書き出した先（.kit-version）へ、別の版から書き出そうとすると、何も書かずに止まり、--diff と --update を案内する。同じ版なら、記録したプリセットで足りないものだけを写し、違うプリセットなら止まる。--diff は付けたプリセットで比べる", () => {
  withTemp((dir) => {
    const core = { files: ["docs/"], settings: "kit/settings.core.json", create: {} };
    const extra = { description: "extra", files: ["extra/"], create: {} };
    const { src, commit, runAt } = kitSource(dir, { core, presets: { extra } });
    write(src, "docs/a.md", "1\n");
    write(src, "extra/a.md", "1\n");
    commit("1");
    const dest = join(dir, "dest");
    mkdirSync(dest);
    gitIn(dest, "init", "-q");
    assert.equal(runAt(dest).status, 0);
    rmSync(join(dest, "docs/a.md"));
    const again = runAt(dest);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(readFileSync(join(dest, "docs/a.md"), "utf8"), "1\n", "同じ版なら、無いものを写す");
    const other = runAt(dest, "--preset", "extra");
    assert.equal(other.status, 1, other.stdout + other.stderr);
    assert.match(other.stderr, /プリセット[\s\S]*presets:[\s\S]*--update/);
    assert.ok(!existsSync(join(dest, "extra")), "記録と違うプリセットでは何も書かない");
    const preview = runAt(dest, "--preset", "extra", "--diff");
    assert.equal(preview.status, 0, preview.stdout + preview.stderr);
    assert.match(preview.stdout, /無い: extra\/a\.md/, "プリセットを足したときの違いを、移植先を変えずに見られる");
    assert.ok(!existsSync(join(dest, "extra")));

    const version = readFileSync(join(dest, ".kit-version"), "utf8");
    write(src, "docs/a.md", "2\n");
    write(src, "docs/b.md", "2\n");
    commit("2");
    const r = runAt(dest);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /--diff[\s\S]*--update/);
    assert.ok(!existsSync(join(dest, "docs/b.md")), "何も書かない");
    assert.equal(readFileSync(join(dest, ".kit-version"), "utf8"), version);
  });
});

test("移植の手順は PORTING.md の 1 か所にあり、移植元の README.md と AGENTS.md の両方から辿れ、固定の絶対パスと特定の CLI にしか無い道具に頼らない", () => {
  for (const entry of ["README.md", "AGENTS.md"]) assert.match(read(entry), /`PORTING\.md`/, entry);
  const text = read("PORTING.md");
  assert.doesNotMatch(text, /\/home\/|\/Users\/|~\/|[A-Za-z]:\\/, "固定の絶対パス");
  assert.doesNotMatch(text, /\b(AskUserQuestion|run_in_background|subagent_type)\b|\/code-review\b/);
  assert.doesNotMatch(read("docs/dev-process.md"), /node kit\/export\.mjs/, "書き出しの使い方を 2 か所に書かない");
});

test("PORTING.md の移植元の版を取り出すコマンドは、移植元を変えずに、既定ブランチにマージ済みの版（作業中のブランチと未コミットの変更を含まない）を一時の場所に取り出す", () => {
  withTemp((dir) => {
    const origin = join(dir, "origin.git");
    const src = join(dir, "移植元");
    gitIn(dir, "init", "-q", "--bare", "-b", "master", origin);
    gitIn(dir, "clone", "-q", origin, src);
    write(src, "kit/a.md", "マージ済み\n");
    gitIn(src, "add", "-A");
    gitIn(src, "commit", "-qm", "1");
    gitIn(src, "push", "-q", "origin", "HEAD");
    gitIn(src, "remote", "set-head", "origin", "-a");
    const merged = gitIn(src, "rev-parse", "HEAD");
    gitIn(src, "switch", "-q", "-c", "work");
    write(src, "kit/a.md", "作業中のコミット\n");
    gitIn(src, "commit", "-qam", "2");
    write(src, "kit/a.md", "未コミット\n");
    const state = () => [
      gitIn(src, "for-each-ref"),
      gitIn(src, "status", "--porcelain"),
      gitIn(src, "rev-parse", "HEAD"),
    ];
    const before = state();

    const block = /```sh\n(src=<移植元>\n[\s\S]*?)```/.exec(read("PORTING.md"))?.[1];
    assert.ok(block, "PORTING.md に、src=<移植元> で始まる sh のコマンドがある");
    const script = `${block.replace("<移植元>", JSON.stringify(src))}\nprintf '%s\\n' "$kit" "$sha"\n`;
    const r = spawnSync("bash", ["-euo", "pipefail", "-c", script], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const [kit = "", sha = ""] = r.stdout.trim().split("\n").slice(-2);
    try {
      assert.equal(sha, merged);
      assert.equal(gitIn(kit, "rev-parse", "HEAD"), merged);
      assert.equal(readFileSync(join(kit, "kit/a.md"), "utf8"), "マージ済み\n");
      assert.equal(gitIn(kit, "status", "--porcelain"), "");
      assert.deepEqual(state(), before, "移植元の参照・作業ツリーを変えない");
    } finally {
      if (kit) rmSync(kit, { recursive: true, force: true });
    }
  });
});
