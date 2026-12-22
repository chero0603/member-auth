// 依存を変える npm のコマンドを、.claude/settings.json の permissions.ask に当てて人に尋ねるか（.claude/hooks/agent-policy.mjs
// の shellDecision。Claude Code は同じ規則を自分で当て、Copilot・Codex はフックがこの判定で尋ねるか止める。#340）と、
// 取り消せない git・gh の操作を permissions.deny で拒否するか（#404）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { shellDecision } from "../.claude/hooks/agent-policy.mjs";

/**
 * 依存を追加・削除・更新する npm のコマンドと、その別名のうち、ふだん書く形（npm 11 の `npm <コマンド> --help` の aliases から、
 * 途中までの形 in・ins・inst・insta・instal と、綴りの誤り isnt…・udpate と、1 文字の r・u を除く。事故で書く形ではないため）
 */
const DEPENDENCY_COMMANDS = {
  install: ["add", "i"],
  uninstall: ["un", "unlink", "remove", "rm"],
  update: ["up", "upgrade"],
};

test("依存を追加・削除・更新する npm のコマンドは、別名でも、引数が無くても、前に npm の設定（--prefix など）を付けても ask", () => {
  for (const [command, aliases] of Object.entries(DEPENDENCY_COMMANDS)) {
    for (const word of [command, ...aliases]) {
      for (const plain of [
        `npm ${word}`,
        `npm ${word} zod`,
        `npm ${word} -D zod`,
        `npm --prefix kit ${word}`,
        `npm --prefix=kit ${word} zod`,
        `npm -C kit ${word} zod`,
        `npm -w kit ${word}`,
        `npm --save-dev ${word} zod`,
      ]) {
        assert.equal(shellDecision(plain), "ask", plain);
      }
    }
  }
});

/** install・uninstall・update 以外で package.json・package-lock.json の依存を変える npm のコマンド（#345） */
const OTHER_DEPENDENCY_FORMS = [
  "audit fix",
  "audit fix --force",
  "audit --audit-level=high fix",
  "dedupe",
  "ddp",
  "link zod",
  "ln zod",
  "link",
  "it zod",
  "install-test zod",
  "pkg set dependencies.zod=1.0.0",
  "pkg delete dependencies.zod",
  "pkg fix",
  "pkg --force set dependencies.zod=1.0.0",
  "pkg -w kit delete dependencies.zod",
  "pkg --force fix",
  "pkg --force fix --json",
  "prune",
  "approve-scripts esbuild",
  "install-scripts approve esbuild",
];

test("install・uninstall・update 以外で依存を変える npm のコマンドも、前に npm の設定を付けても ask", () => {
  for (const form of OTHER_DEPENDENCY_FORMS) {
    for (const plain of [`npm ${form}`, `npm --prefix kit ${form}`, `npm -w kit ${form}`]) {
      assert.equal(shellDecision(plain), "ask", plain);
    }
  }
});

test("npm install で始まるコマンド（install-test など）は、前からの規則のとおり ask", () => {
  for (const plain of ["npm install-test zod", "npm install-ci-test"]) {
    assert.equal(shellDecision(plain), "ask", plain);
  }
});

test("依存を変えない npm のコマンド（確かめ・入れ直し・一覧・スクリプト）は、--prefix を付けても ask にしない", () => {
  for (const plain of [
    "npm test",
    "npm run check",
    "npm run -s check",
    "npm run check:fast",
    "npm ci",
    "npm ls",
    "npm ls zod",
    "npm view hono version",
    "npm --prefix kit test",
    "npm --prefix kit run check",
    "npm --prefix kit ci",
    "npm -C kit ls zod",
    "npm audit",
    "npm audit --json",
    "npm audit signatures",
    "npm pkg get dependencies",
    "npm pkg get",
    "npm pkg --json get dependencies",
    "npm --prefix kit ls dedupe-library",
    "npm --prefix kit audit",
    "npm ls dedupe",
    "npm view prune version",
  ]) {
    assert.equal(shellDecision(plain), "allow", plain);
  }
});

// 規則はコマンドと引数を見分けないので、前に npm の設定を付けると、引数に依存を変えるコマンドの名前を渡す読み取りにも当たる。
// 依存は変わらず尋ねるだけなので、安全側の聞きすぎとして受け入れた（2026-12-21 に人が決めた。#345）
test("前に npm の設定を付けた読み取りで、引数が依存を変えるコマンドの名前なら ask（安全側の聞きすぎ）", () => {
  for (const plain of ["npm --prefix kit ls dedupe", "npm --prefix kit ls update"]) {
    assert.equal(shellDecision(plain), "ask", plain);
  }
});

test("依存を変えない npm のコマンドは、名前が別名で始まるパッケージ（update-browserslist-db・undici など）を渡しても ask にしない", () => {
  for (const plain of [
    "npm ls update-browserslist-db",
    "npm --prefix kit ls update-browserslist-db",
    "npm view undici version",
    "npm ls unenv",
    "npm ls inherits",
    "npm ls rxjs",
    "npm explain remove-trailing-separator",
    "npm view addressparser",
  ]) {
    assert.equal(shellDecision(plain), "allow", plain);
  }
});

/** 未コミットの変更か stash を消し、git では戻せないコマンドの、ふだん書く形（#404） */
const LOSES_WORK = [
  "git reset --hard",
  "git reset --hard HEAD~1",
  "git reset -q --hard origin/main",
  "git clean -f",
  "git clean -fd",
  "git clean -fdx",
  "git clean -xdf",
  "git clean -d -f",
  "git clean --force",
  "git checkout -- .",
  "git checkout -- src/app.ts",
  "git checkout HEAD -- src/app.ts",
  "git checkout .",
  "git stash drop",
  "git stash drop stash@{1}",
  "git stash clear",
];

test("未コミットの変更か stash を消す git のコマンドは拒否する", () => {
  for (const plain of LOSES_WORK) assert.equal(shellDecision(plain), "deny", plain);
});

test("リポジトリを消す・公開の範囲などの設定を変える gh のコマンドは拒否し、読むだけのものは通す", () => {
  for (const plain of [
    "gh repo delete",
    "gh repo delete o/r --yes",
    "gh repo edit --visibility private",
    "gh repo edit",
  ])
    assert.equal(shellDecision(plain), "deny", plain);
  for (const plain of ["gh repo view", "gh repo view --json visibility"])
    assert.equal(shellDecision(plain), "allow", plain);
});

test("変更を消さない git のコマンドと、復旧の手順で案内する git restore は拒否しない", () => {
  for (const plain of [
    "git clean -n",
    "git clean -nd",
    "git clean --dry-run",
    "git restore src/app.ts",
    "git restore --staged src/app.ts",
    "git stash push -u -m issue-404",
    "git stash list",
    "git stash pop",
    "git reset --keep origin/main",
    "git reset --soft HEAD~1",
    "git checkout main",
    "git checkout -b chore/404-guard",
    "git checkout .github-sync",
  ])
    assert.equal(shellDecision(plain), "allow", plain);
});

test("書き出しのひな形（kit/settings.core.json）も、このリポジトリと同じ git の操作を拒否する", () => {
  const gitDeny = (file: string) => {
    const json: unknown = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
    assert.ok(typeof json === "object" && json !== null && "permissions" in json);
    const { permissions } = json;
    assert.ok(typeof permissions === "object" && permissions !== null && "deny" in permissions);
    assert.ok(Array.isArray(permissions.deny));
    return permissions.deny.map(String).filter((rule) => rule.startsWith("Bash(git "));
  };
  assert.deepEqual(gitDeny("kit/settings.core.json"), gitDeny(".claude/settings.json"));
});
