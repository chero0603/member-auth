// 週 1 回の定期の起動（kit/weekly.mjs）の判定と、Claude Code に渡す指示の文（kit/weekly.ts）
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { WEEKLY_PROMPT, weeklyStep } from "../kit/weekly.ts";

test("kit/attention.mjs が 0（処理するものがある）のときだけ、Claude Code を起動する", () => {
  assert.equal(weeklyStep(0), "start");
});

test("kit/attention.mjs が 1（何も無い）なら、Claude Code を起動せずに正常に終える", () => {
  assert.equal(weeklyStep(1), "skip");
});

test("kit/attention.mjs が 2（調べられない）・ほかの値・起動できない（null）なら、Claude Code を起動せずに失敗で終える", () => {
  for (const status of [2, 3, 127, null]) assert.equal(weeklyStep(status), "stop", String(status));
});

test("指示の文は、審査とマージの手順（/pr-merge）と、既定ブランチの CI が赤のときの手順（/issue-run の手順 1）を読ませる", () => {
  assert.match(WEEKLY_PROMPT, /`\.agents\/skills\/pr-merge\/SKILL\.md`/);
  assert.match(WEEKLY_PROMPT, /`\.agents\/skills\/issue-run\/SKILL\.md` の手順 1/);
  assert.match(WEEKLY_PROMPT, /Dependabot の PR/);
  assert.match(WEEKLY_PROMPT, /既定ブランチの CI/);
  assert.match(WEEKLY_PROMPT, /週次の変異テスト/);
  assert.match(WEEKLY_PROMPT, /人の承認が要る PR/);
  assert.match(WEEKLY_PROMPT, /PR コメント/);
});

test("指示の文に書いたリポジトリのパスは、すべて実在する（名前を変えたら、指示も直す）", () => {
  // `…` の中の、.agents/・.claude/・kit/ で始まる語（コマンドの引数も）
  const paths = [...WEEKLY_PROMPT.matchAll(/`[^`]*`/g)].flatMap(
    (m) => m[0].match(/(?:\.agents|\.claude|kit)\/[^`\s]+/g) ?? [],
  );
  assert.deepEqual(
    [...paths].sort(),
    [".agents/skills/issue-run/SKILL.md", ".agents/skills/pr-merge/SKILL.md", "kit/attention.mjs"],
    "指示の文のパスを拾える",
  );
  for (const path of paths) assert.ok(existsSync(path), `${path} が無い`);
});

test("週次処理は両方あっても既定の master を使い、判定不能や矛盾時は起動しない", (t) => {
  const base = mkdtempSync(join(tmpdir(), "weekly-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const remote = join(base, "remote.git");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: base,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "--bare", "-b", "master", remote);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", remote);
  mkdirSync(join(base, "kit"));
  writeFileSync(join(base, "kit/attention.mjs"), "process.exit(0);");
  writeFileSync(join(base, "kit/worktree-setup.mjs"), "process.exit(0);");
  git("add", "kit");
  git("commit", "-qm", "既定の版");
  const master = git("rev-parse", "HEAD");
  git("push", "-q", "origin", "HEAD:refs/heads/master");
  git("commit", "--allow-empty", "-qm", "別の版");
  git("push", "-q", "origin", "main");
  const stub = join(base, "cli.cjs");
  writeFileSync(
    stub,
    `
    const cp=require("node:child_process");
    const run=cp.spawnSync;
    cp.spawnSync=(cmd,args,options)=>{
      if(cmd!=="claude") return run(cmd,args,options);
      console.log("起動 "+cp.execFileSync("git",["rev-parse","HEAD"],{cwd:options.cwd,encoding:"utf8"}).trim());
      return {status:0};
    };
    require("node:module").syncBuiltinESMExports();`,
  );
  const start = () =>
    spawnSync("node", ["--require", stub, fileURLToPath(new URL("../kit/weekly.mjs", import.meta.url))], {
      cwd: base,
      encoding: "utf8",
    });
  git("remote", "set-head", "origin", "main");
  const mismatch = start();
  assert.notEqual(mismatch.status, 0);
  assert.doesNotMatch(mismatch.stdout, /起動 [0-9a-f]{40}/);
  git("remote", "set-head", "origin", "master");
  const result = start();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("起動 " + master), result.stdout);
  git("--git-dir", remote, "symbolic-ref", "HEAD", "refs/heads/unknown");
  const unknown = start();
  assert.notEqual(unknown.status, 0);
  assert.doesNotMatch(unknown.stdout, /起動 [0-9a-f]{40}/);
});

test("週次（schedule）でも手動でも、Windows でも、既定ブランチをシェルの環境変数として渡す", () => {
  const dir = new URL("../.github/workflows/", import.meta.url);
  // schedule の github.event には repository が無い。schedule は既定ブランチで動くので、そのときは ref_name を使う
  for (const name of readdirSync(dir)) {
    const workflow = readFileSync(new URL(name, dir), "utf8");
    if (!/^\s+schedule:/m.test(workflow)) continue;
    for (const line of workflow.split("\n").filter((l) => l.includes("github.event.repository.default_branch"))) {
      assert.ok(line.includes("github.event.repository.default_branch || github.ref_name"), `${name}: ${line.trim()}`);
    }
  }
  const workflow = readFileSync(new URL("cross-platform.yml", dir), "utf8");
  assert.match(
    workflow,
    /Set origin HEAD\s+shell: bash\s+env:\s+PRIMARY: \$\{\{ github\.event\.repository\.default_branch \|\| github\.ref_name \}\}\s+run: [|]/,
  );
  assert.ok(workflow.includes('git remote set-head origin "$PRIMARY"'));
});
