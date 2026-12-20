// kit.config.json（このリポジトリに固有の値を 1 か所に集めたもの）の形の判定（kit/config.ts）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isRecord, parseKitConfig } from "../kit/config.ts";

const real: unknown = JSON.parse(readFileSync(new URL("../kit.config.json", import.meta.url), "utf8"));

test("このリポジトリの kit.config.json は、形が正しい", () => {
  const parsed = parseKitConfig(real);
  assert.ok("config" in parsed, JSON.stringify(parsed));
  assert.equal(typeof parsed.config.project?.number, "number");
});

test("足りない項目と形の違う項目を、名前で挙げる", () => {
  const parsed = parseKitConfig({ project: { owner: "o", number: "2" }, commands: { check: "npm run check" } });
  assert.ok("problems" in parsed);
  for (const name of [
    "project.number",
    "commands.install",
    "commands.test",
    "commands.secrets",
    "dependencyFiles",
    "securityReviewPaths",
    "docs.rules",
    "docs.shared",
    "bypass.extensions",
    "bypass.patterns",
  ]) {
    assert.ok(
      parsed.problems.some((p) => p.startsWith(`${name}（`)),
      `${name} を挙げる: ${parsed.problems.join(" / ")}`,
    );
  }
  assert.ok(!parsed.problems.some((p) => p.startsWith("project.owner（")), "正しい項目は挙げない");
  assert.ok(!parsed.problems.some((p) => p.startsWith("nodeVersionFile（")), "書かなくてよい項目は挙げない");
  assert.ok(!parsed.problems.some((p) => p.startsWith("docs.dependencyReview（")), "書かなくてよい項目は挙げない");
  assert.ok(!parsed.problems.some((p) => p.startsWith("deployPaths（")), "書かなくてよい項目は挙げない");
  assert.ok(!parsed.problems.some((p) => p.startsWith("mutation")), "書かなくてよい項目は挙げない");
  assert.ok(!parsed.problems.some((p) => p.startsWith("codeReview（")), "書かなくてよい項目は挙げない");
  assert.ok(!parsed.problems.some((p) => p.startsWith("docs.devProcess（")), "書かなくてよい項目は挙げない");
});

test("project と docs.devProcess は、GitHub の流れを使わないプロジェクトでは書かなくてよく、書いたときは形を確かめる", () => {
  assert.ok(isRecord(real) && isRecord(real["docs"]));
  const { project: _, ...withoutProject } = real;
  const { devProcess: __, ...docs } = real["docs"];
  const parsed = parseKitConfig({ ...withoutProject, docs });
  assert.ok("config" in parsed, JSON.stringify(parsed));
  assert.equal(parsed.config.project, undefined);
  assert.equal(parsed.config.docs.devProcess, undefined);
  const wrong = parseKitConfig({ ...real, project: { owner: "", number: 0 }, docs: { ...docs, devProcess: 1 } });
  assert.ok("problems" in wrong);
  assert.deepEqual(
    wrong.problems.map((p) => p.split("（")[0]),
    ["docs.devProcess", "project.owner", "project.number"],
  );
});

test("本番に出るファイル（deployPaths）は、書くなら文字列の配列。書かなければ config に無い", () => {
  assert.ok(typeof real === "object" && real !== null);
  for (const deployPaths of [[], "src/", [1]]) {
    const wrong = parseKitConfig({ ...real, deployPaths });
    assert.ok("problems" in wrong && wrong.problems.some((p) => p.startsWith("deployPaths（")), JSON.stringify(wrong));
  }
  const right = parseKitConfig({ ...real, deployPaths: ["src/", "app.jsonc"] });
  assert.ok("config" in right, JSON.stringify(right));
  assert.deepEqual(right.config.deployPaths, ["src/", "app.jsonc"]);
  const none: Record<string, unknown> = { ...real };
  delete none["deployPaths"];
  const parsed = parseKitConfig(none);
  assert.ok("config" in parsed && !("deployPaths" in parsed.config), JSON.stringify(parsed));
});

test("依存の更新の固有の観点（docs.dependencyReview）は、書くなら文字列。書かなければ config に無い", () => {
  assert.ok(typeof real === "object" && real !== null && "docs" in real);
  const docs = { rules: "r.md", devProcess: "d.md", shared: ["docs"] };
  const wrong = parseKitConfig({ ...real, docs: { ...docs, dependencyReview: 1 } });
  assert.ok("problems" in wrong && wrong.problems.some((p) => p.startsWith("docs.dependencyReview（")));
  const right = parseKitConfig({ ...real, docs: { ...docs, dependencyReview: "x.md" } });
  assert.ok("config" in right && right.config.docs.dependencyReview === "x.md", JSON.stringify(right));
  const none = parseKitConfig({ ...real, docs });
  assert.ok("config" in none && !("dependencyReview" in none.config.docs), JSON.stringify(none));
});

test("ミューテーションテスト（mutation）は、書くならパスと拡張子の配列とコマンド。書かなければ config に無い（行わない）", () => {
  assert.ok(typeof real === "object" && real !== null);
  const mutation = { paths: ["src/domain/", "kit/"], extensions: [".ts"], command: "node run.mjs" };
  const right = parseKitConfig({ ...real, mutation });
  assert.ok("config" in right, JSON.stringify(right));
  assert.deepEqual(right.config.mutation, mutation);
  const exclude = ["src/domain/view.ts"];
  const excluding = parseKitConfig({ ...real, mutation: { ...mutation, exclude } });
  assert.ok("config" in excluding, JSON.stringify(excluding));
  assert.deepEqual(excluding.config.mutation, { ...mutation, exclude }, "除くファイルは、書かなくてもよい");
  // 足りない・形の違う項目は、名前と求める形で挙げる
  const cases: [string, unknown][] = [
    ["mutation.paths（文字列の配列）", { ...mutation, paths: [] }],
    ["mutation.extensions（文字列の配列）", { ...mutation, extensions: "ts" }],
    ["mutation.exclude（文字列の配列）", { ...mutation, exclude: "src/" }],
    ["mutation.command（文字列）", { ...mutation, command: "" }],
    ["mutation.paths（文字列の配列）", "src/"],
  ];
  for (const [problem, wrong] of cases) {
    const parsed = parseKitConfig({ ...real, mutation: wrong });
    assert.ok("problems" in parsed && parsed.problems.includes(problem), JSON.stringify(parsed));
  }
  const none: Record<string, unknown> = { ...real };
  delete none["mutation"];
  const parsed = parseKitConfig(none);
  assert.ok("config" in parsed && !("mutation" in parsed.config), JSON.stringify(parsed));
});

test("正しさの審査のコマンド（codeReview）は、書くなら文字列。書かなければ config に無い（CLI ごとの代わりで審査する）", () => {
  assert.ok(typeof real === "object" && real !== null);
  for (const codeReview of ["", 1, ["node", "review.mjs"]]) {
    const wrong = parseKitConfig({ ...real, codeReview });
    assert.ok("problems" in wrong && wrong.problems.includes("codeReview（文字列）"), JSON.stringify(wrong));
  }
  const right = parseKitConfig({ ...real, codeReview: "node review.mjs" });
  assert.ok("config" in right && right.config.codeReview === "node review.mjs", JSON.stringify(right));
  const none: Record<string, unknown> = { ...real };
  delete none["codeReview"];
  const parsed = parseKitConfig(none);
  assert.ok("config" in parsed && !("codeReview" in parsed.config), JSON.stringify(parsed));
});

test("無人実行の隔離環境（sandbox）は、書くなら許可リストとエージェントのコマンドが要り、形が違えば項目の名前で挙げる。書かなければ config に無い", () => {
  assert.ok(isRecord(real) && isRecord(real["sandbox"]));
  const sandbox = real["sandbox"];
  const agent = isRecord(sandbox["agent"]) ? sandbox["agent"] : {};
  const right = parseKitConfig(real);
  assert.ok("config" in right && right.config.sandbox, JSON.stringify(right));
  assert.deepEqual(right.config.sandbox, sandbox, "このリポジトリの値をそのまま読む");
  const { packages: _p, ...minimal } = sandbox;
  const { env: _e, ...minimalAgent } = agent;
  const least = parseKitConfig({ ...real, sandbox: { ...minimal, agent: minimalAgent } });
  assert.ok("config" in least && least.config.sandbox, JSON.stringify(least));
  assert.ok(!("packages" in least.config.sandbox) && !("env" in least.config.sandbox.agent), "書かなくてよい項目");
  const cases: [string, unknown][] = [
    ["sandbox.allow（文字列の配列）", { ...sandbox, allow: [] }],
    ["sandbox.allow（文字列の配列）", { ...sandbox, allow: "github.com" }],
    ["sandbox.packages（文字列の配列）", { ...sandbox, packages: "python3" }],
    ["sandbox.agent.install（文字列）", { ...sandbox, agent: { ...agent, install: "" } }],
    ["sandbox.agent.env（環境変数の名前から文字列への対応）", { ...sandbox, agent: { ...agent, env: { A: 1 } } }],
    ["sandbox.agent.env（環境変数の名前から文字列への対応）", { ...sandbox, agent: { ...agent, env: { "A-B": "1" } } }],
    ["sandbox.agent.login（文字列の配列）", { ...sandbox, agent: { ...agent, login: "claude auth login" } }],
    ["sandbox.agent.status（文字列の配列）", { ...sandbox, agent: { ...agent, status: [] } }],
    ["sandbox.agent.run（文字列の配列）", { ...sandbox, agent: { ...agent, run: [""] } }],
    ["sandbox.agent.resume（文字列の配列）", { ...sandbox, agent: { ...agent, resume: undefined } }],
    ["sandbox.agent.install（文字列）", { ...sandbox, agent: "claude" }],
    ["sandbox.allow（文字列の配列）", "docker"],
  ];
  for (const [problem, wrong] of cases) {
    const parsed = parseKitConfig({ ...real, sandbox: wrong });
    assert.ok("problems" in parsed && parsed.problems.includes(problem), `${problem}: ${JSON.stringify(parsed)}`);
  }
  const none: Record<string, unknown> = { ...real };
  delete none["sandbox"];
  const parsed = parseKitConfig(none);
  assert.ok("config" in parsed && !("sandbox" in parsed.config), JSON.stringify(parsed));
});

test("抑止の書き方は、正規表現として読めないと止める", () => {
  assert.ok(typeof real === "object" && real !== null);
  const parsed = parseKitConfig({
    ...real,
    bypass: { extensions: [".ts"], patterns: [{ pattern: "(", why: "壊れた式" }] },
  });
  assert.ok("problems" in parsed);
  assert.ok(
    parsed.problems.some((p) => p.startsWith("bypass.patterns[0].pattern（")),
    parsed.problems.join(" / "),
  );
  // 空にすると抑止の検査が黙って外れるので、ほかの一覧と同じく 1 つ以上を求める
  const empty = parseKitConfig({ ...real, bypass: { extensions: [".ts"], patterns: [] } });
  assert.ok(
    "problems" in empty && empty.problems.some((p) => p.startsWith("bypass.patterns（")),
    JSON.stringify(empty),
  );
});

test("kit.config.json の形でなければ止める", () => {
  for (const value of [null, "text", []]) {
    const parsed = parseKitConfig(value);
    assert.ok("problems" in parsed && parsed.problems.length > 0, JSON.stringify(value));
  }
});

test("再現テスト（regressionTests）は、書くならパスと拡張子の配列とコマンドの組の配列。書かなければ config に無い（行わない）", () => {
  assert.ok(isRecord(real));
  const entry = { paths: ["test/"], extensions: [".test.ts"], command: "node --test" };
  const other = { paths: ["e2e/"], extensions: [".mjs"], support: ["e2e.mjs"], command: "node e2e.mjs" };
  const right = parseKitConfig({ ...real, regressionTests: [entry, other] });
  assert.ok("config" in right, JSON.stringify(right));
  assert.deepEqual(right.config.regressionTests, [entry, other]);
  const wrongs: [string, unknown][] = [
    ["regressionTests（1 つ以上の配列）", []],
    ["regressionTests（1 つ以上の配列）", entry],
    ["regressionTests[0].command（文字列）", ["test/"]],
    ["regressionTests[1].paths（文字列の配列）", [entry, { ...entry, paths: [] }]],
    ["regressionTests[1].extensions（文字列の配列）", [entry, { ...entry, extensions: ".ts" }]],
    ["regressionTests[1].support（文字列の配列）", [entry, { ...entry, support: [] }]],
    ["regressionTests[1].command（文字列）", [entry, { ...entry, command: "" }]],
  ];
  for (const [problem, wrong] of wrongs) {
    const parsed = parseKitConfig({ ...real, regressionTests: wrong });
    assert.ok("problems" in parsed && parsed.problems.includes(problem), `${problem}: ${JSON.stringify(parsed)}`);
  }
  const { regressionTests: _, ...none } = real;
  const parsed = parseKitConfig(none);
  assert.ok("config" in parsed && !("regressionTests" in parsed.config), JSON.stringify(parsed));
});

test("形の違う項目は、名前と求める形で、すべて挙げる", () => {
  assert.deepEqual(parseKitConfig({ bypass: { patterns: [{}] } }), {
    problems: [
      "bypass.patterns[0].pattern（正規表現の文字列）",
      "bypass.patterns[0].why（文字列）",
      "commands.install（文字列）",
      "commands.check（文字列）",
      "commands.test（文字列）",
      "commands.secrets（文字列）",
      "dependencyFiles（文字列の配列）",
      "securityReviewPaths（文字列の配列）",
      "docs.rules（文字列）",
      "docs.shared（文字列の配列）",
      "bypass.extensions（文字列の配列）",
    ],
  });
  assert.ok(isRecord(real));
  const patterns = [{ pattern: 1, why: "例" }];
  const cases: [string, Record<string, unknown>][] = [
    ["project.number（正の整数）", { project: { owner: "o", number: 0 } }],
    ["project.number（正の整数）", { project: { owner: "o", number: 1.5 } }],
    ["nodeVersionFile（文字列）", { nodeVersionFile: 26 }],
    ["deployPaths（文字列の配列）", { deployPaths: ["src/", 1] }],
    ["docs.dependencyReview（文字列）", { docs: { rules: "r", devProcess: "d", shared: ["s"], dependencyReview: 1 } }],
    ["bypass.patterns（1 つ以上の配列）", { bypass: { extensions: [".ts"] } }],
    // 数は正規表現に直せてしまうので、文字列でないことを先に確かめる
    ["bypass.patterns[0].pattern（正規表現の文字列）", { bypass: { extensions: [".ts"], patterns } }],
  ];
  for (const [problem, over] of cases) {
    assert.deepEqual(parseKitConfig({ ...real, ...over }), { problems: [problem] });
  }
});

test("Node の版を書いたファイル（nodeVersionFile）は、書けば config に入る", () => {
  assert.ok(isRecord(real));
  const parsed = parseKitConfig({ ...real, nodeVersionFile: ".node-version" });
  assert.ok("config" in parsed && parsed.config.nodeVersionFile === ".node-version", JSON.stringify(parsed));
});

test("移植先が kit から外したもの（omit）は、書くなら文字列の配列（空も可）。書かなければ config に無い", () => {
  assert.ok(isRecord(real));
  const omit = [".claude/hooks/stop-check.mjs", ".nvmrc", "kit.mutants.json", ".github/workflows/ci.yml"];
  const parsed = parseKitConfig({ ...real, omit });
  assert.ok("config" in parsed, JSON.stringify(parsed));
  assert.deepEqual(parsed.config.omit, omit);
  const empty = parseKitConfig({ ...real, omit: [] });
  assert.ok("config" in empty, JSON.stringify(empty));
  const none = parseKitConfig(real);
  assert.ok("config" in none && !("omit" in none.config));
  for (const wrong of [".githooks/", [1], [""]]) {
    const r = parseKitConfig({ ...real, omit: wrong });
    assert.ok("problems" in r && r.problems.some((p) => p.startsWith("omit（")), JSON.stringify(wrong));
  }
});

test("omit で、Git のフック・直接のマージと秘密の値のファイルを止めるフック・Codex への配線・kit の道具（と、それを含むディレクトリ）は外せない", () => {
  assert.ok(isRecord(real));
  for (const guard of [
    ".githooks/",
    ".githooks/pre-push",
    ".githooks/pre-commit",
    ".claude/",
    ".claude/hooks/",
    ".claude/hooks/merge-gate.mjs",
    ".claude/hooks/private-files.mjs",
    ".claude/hooks/agent-io.mjs",
    ".claude/hooks/agent-policy.mjs",
    ".claude/hooks/shell-commands.mjs",
    ".codex/hooks.json",
    "kit/",
    "kit/run.mjs",
  ]) {
    const r = parseKitConfig({ ...real, omit: [".nvmrc", guard] });
    assert.ok("problems" in r, guard);
    assert.deepEqual(
      r.problems.filter((p) => p.startsWith("omit")),
      [`omit の ${guard}（外せない保護を外します。Git のフックは .githooks/ に 1 つにまとめます）`],
    );
  }
});
