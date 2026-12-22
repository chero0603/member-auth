import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { parseKitConfig } from "../kit/config.ts";
import { agentReviewDescription, localTestDescription } from "../kit/gate.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const head = "a".repeat(40);
const base = "b".repeat(40);
const merged = "c".repeat(40);

test("拒否設定に前方ワイルドカードを置かない", () => {
  for (const path of [".claude/settings.json", "kit/settings.core.json"])
    assert.doesNotMatch(readFileSync(join(root, path), "utf8"), /"Bash\(\*/);
});

/** フックの答え。止めたら deny（3 つの CLI が理由を出せる JSON）、通したら allow、それ以外は終了コード */
const decide = (r: { status: number | null; stdout: string }) =>
  r.status !== 0 ? `exit ${r.status}` : /"permissionDecision":"deny"/.test(r.stdout) ? "deny" : "allow";

test("AI のフックは直接マージ・合格の手書き・本番操作を止め、共通コマンドは通す", () => {
  const hook = (command: string, tool = "Bash") =>
    decide(
      spawnSync("node", [join(root, ".claude/hooks/merge-gate.mjs")], {
        input: JSON.stringify({ tool_name: tool, tool_input: { command } }),
        encoding: "utf8",
      }),
    );
  for (const cmd of [
    "gh pr merge 9 --squash --match-head-commit " + head,
    "gh pr -R o/r merge 9",
    "gh pr --repo=o/r merge 9",
    "gh -R o/r pr merge 9",
    "gh api repos/o/r/statuses/" + head,
    "git push origin HEAD:main",
    "git push origin HEAD:master",
    "git commit --no-verify",
    "npm run deploy",
    "npm run dev",
    "npm run dev -- x",
    "npm run dev:nodocker",
    "node scripts/dev.mjs",
    "cd x && wrangler dev",
    "FOO=1 npx wrangler deploy",
    'bash -c "npx wrangler deploy"',
    ...[
      "deploy",
      "deployments",
      "secret",
      "login",
      "auth",
      "versions",
      "delete",
      "rollback",
      "triggers",
      "preview",
      "tail",
      "d1 delete",
      "d1 time-travel",
      "r2 bucket",
      "d1 list --remote",
      "--remote",
    ].map((op) => "npx wrangler " + op),
    "cat .dev.vars",
    'cat "./.dev.vars"',
    "grep x ~/.config/member-auth/dev.vars",
    "cat .env",
    "grep -efoo .env",
    "grep -- '-x' .dev.vars",
    "grep -neTOKEN ~/.config/member-auth/dev.vars",
    "grep -ne TOKEN .dev.vars",
    "grep -nf.dev.vars README.md",
    "grep -A 3 TOKEN .env",
    "grep .dev.vars -e TOKEN",
    "npm exec wrangler deploy",
    "timeout 60 gh pr merge 286 --squash",
    "timeout 30 npx wrangler deploy",
    "timeout -s TERM -k 2s -- 30s git push --force",
    "timeout --signal=TERM 10 bash <<'EOF'\nwrangler deploy\nEOF",
    "cat <<'EOF' | bash\nwrangler deploy\nEOF",
    "cat <<< 'wrangler deploy' | sh",
    "git commit -t .env",
    "git commit -am 'text' --no-verify",
    "bash <<'EOF'\nnpx wrangler deploy\nEOF",
    "bash -lc 'git push --force'",
    "cat ~/.config/member-auth/dev.vars",
    "cat .dev.vars.example",
    "npm exec -- wrangler deploy",
    "/usr/bin/npm exec -- wrangler deploy",
    "/usr/bin/env /usr/bin/npm exec wrangler deploy",
    "/usr/bin/npx wrangler deploy",
    "git commit -m 'ok' -qn",
    "cat dir/.env.local",
    "echo x < .env",
    "echo $(cat .dev.vars)",
    "git commit -n -m x",
    "git commit -q -n",
    "git push --force",
    "git push origin --force-with-lease",
    "git push -f",
    "git push origin -f",
    "git push origin +HEAD:x",
    "git -c core.hooksPath=x commit",
    "cat <<EOF\n$(cat .dev.vars)\nEOF",
    "cat <<'END'\nx\nEND\ncat .dev.vars",
    "git commit -m 'ok' && git push origin main",
    "git commit -F - <<EOF\nx\nEOF\ngit commit -n",
  ])
    assert.equal(hook(cmd), "deny", cmd);
  assert.equal(hook("", "mcp__github__merge_pull_request"), "deny");
  const raw = (payload: object | string) =>
    decide(
      spawnSync("node", [join(root, ".claude/hooks/merge-gate.mjs")], {
        input: typeof payload === "string" ? payload : JSON.stringify(payload),
        encoding: "utf8",
      }),
    );
  assert.equal(raw({ tool_name: "TaskStop", tool_input: { task_id: "b1" } }), "allow");
  assert.equal(raw({ tool_name: "Bash", tool_input: {} }), "deny");
  assert.equal(raw("読めない入力"), "deny");
  assert.equal(hook("node kit/merge.mjs 9 " + head), "allow");
  assert.equal(hook("git status"), "allow");
  assert.equal(hook("gh pr view 9 --json mergeable,mergeCommit"), "allow");
  assert.equal(hook("gh pr list --search merge"), "allow");
  for (const cmd of [
    "git commit -F - <<'END'\nwrangler dev\nwrangler d1 delete\nEND",
    "python <<'PY'\nprint('gh pr merge --no-verify')\nPY",
    'git commit -m "wrangler dev" | head -n 5',
    "git commit -m 'test -n x'",
    "gh pr create --body 'gh pr merge; cat .dev.vars'",
    "printf '%s' 'git push --force'",
    "echo 'cat .env; gh api statuses'",
    "grep 'wrangler deploy' README.md",
    "cat dev.vars.example",
    "head -n 5",
    "/usr/bin/npm exec -- node --version",
    "bash -c \"echo 'cat .dev.vars'\"",
    "git commit -am '説明 .env'",
    "grep -e '.env' README.md",
    "grep -A 2 '.dev.vars' README.md",
    "grep -A 3 '.dev.vars' README.md",
    "grep -ne '.dev.vars' README.md",
    "grep -- '.env' README.md",
    "grep bash <<'EOF'\nwrangler deploy\nEOF",
    "grep bash <<< 'wrangler deploy'",
    "node -p 'process.env.NODE_ENV'",
    "npm run dev:isolated",
  ])
    assert.equal(hook(cmd), "allow", cmd);
});

// git・gh の呼び出しをすべて差し替え、マージまで到達した場合だけ引数を出力する。
const mock = `
const cp=require("node:child_process");
const [mode, head, base, merged, local, review]=JSON.parse(require("node:fs").readFileSync(__dirname+"/args.json","utf8"));
const audit = process.argv.includes("--audit");
const ok={status:"completed",conclusion:"success"};
const number=9;
const target=mode==="master"||mode==="wrong-base"?"master":"main";
const pr={number,state:"OPEN",headRefOid:mode==="changed"?base:head,baseRefName:mode==="master"?"master":"main",headRefName:"chore/1-task",
  isDraft:false,body:"Closes #1"+(mode==="body"?"":"\\n## Decisions\\nなし"),commits:[],
  head:{sha:head,ref:"chore/1-task"},base:{ref:mode==="master"?"master":"main"},merged_at:"today",merge_commit_sha:merged};
const encode=JSON.stringify;
cp.spawnSync=(cmd,args)=>{
  if (cmd==="git" && args[0]==="ls-remote" && args[1]==="--symref") return {status:0,stdout:"ref: refs/heads/"+target+"\\tHEAD\\n"};
  if (cmd==="git" && args[0]==="symbolic-ref") return {status:0,stdout:"refs/remotes/origin/"+target};
  if (cmd==="git" && args[0]==="remote") return {status:0,stdout:"https://github.com/o/r.git"};
  if (cmd==="gh" && args.includes("defaultBranchRef")) return {status:0,stdout:mode==="conflict"?"master":mode==="unknown"?"":target};

  if(cmd==="gh" && args[0]==="repo") return {status:0,stdout:"o/r"};
  if(cmd==="git" && args[0]==="diff") return {status:0,stdout:mode==="diff"?"other":"reviewed"};
  throw Error(args.join(" "));
};
cp.execFileSync=(cmd,args)=>{
  if(cmd==="git"){
    if(args[0]==="rev-parse") return args[1]==="origin/"+target?base:audit?merged:head;
    if(args[0]==="status") return mode==="dirty"?" M file":"";
    if(args[0]==="rev-list") return merged;
    if(args[0]==="show") return base;
    if(args[0]==="ls-remote") return mode==="race"?head:base;
    if(args[0]==="fetch" || args[0]==="merge-base") return "";
  }
  if(cmd==="gh"){
    if(args[0]==="pr" && args[1]==="view") return encode(pr);
    if(args[0]==="pr" && args[1]==="merge"){ console.log("MERGE "+args.join(" ")); return ""; }
    if(args[0]==="api"){
      const url=args[1];
      if(url.endsWith("/pulls")) return encode(mode==="direct"?[]:[pr]);
      if(url.endsWith("/status")) return encode({statuses:[
        {context:"local-test",state:mode==="pending"?"pending":"success",description:mode==="moved"?local.replace(base,head):local},
        {context:"agent-review",state:"success",description:review}
      ].filter(s=>s.context!==mode)});
      if(url.includes("/workflows/ci.yml/runs?")){
        if(mode==="offline") throw Error("offline");
        if(!url.includes("branch=chore%2F1-task&")) throw Error("PR のブランチで絞っていない: "+url);
        // マージ後は GitHub が pull_requests を空にする（merged）。other は同じ SHA の別ブランチの PR の run
        return encode({workflow_runs:mode==="absent"?[]:[{...ok,id:42,run_attempt:2,display_title:mode==="missing-title"?null:"ci pull_request 9 "+(mode==="old-target"?"master":target),
          head_branch:mode==="other"?"chore/2-copy":"chore/1-task",
          event:mode==="dispatch"?"workflow_dispatch":"pull_request",
          conclusion:mode==="red"?"failure":"success",head_sha:mode==="old"?base:head,pull_requests:mode==="merged"?[]:[pr]}]});
      }
      if(url.endsWith("/42/attempts/2/jobs") || url.endsWith("/42/attempts/1/jobs")){
        const old=url.endsWith("/1/jobs");
        const jobs=[{name:"ci",...ok,
        steps:["Install dependencies","Check code and tests","Check secrets"].map(name=>({...ok,name,conclusion:mode==="skip"&&!old?"skipped":"success"}))},
        ...(mode==="missing-decisions"?[]:[{name:"decisions",...ok,steps:[{...ok,name:"Measure decisions",conclusion:mode==="skip-decisions"&&!old?"skipped":"success"}]}])];
        if(mode==="retry-ci" || mode==="retry-decisions")return encode({jobs:jobs.filter(j=>old !== (mode==="retry-"+j.name))});
        return encode({jobs});
      }
    }
  }
  throw Error(cmd+" "+args.join(" "));
};
require("node:module").syncBuiltinESMExports();
`;

test("フックが無くても最新の審査・検査・PR CI が揃うまでマージせず、main でも照合する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "merge-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = join(dir, "mock.cjs");
  writeFileSync(stub, mock);
  const invoke = (mode: string, audit = false) => {
    writeFileSync(
      join(dir, "args.json"),
      JSON.stringify([
        mode,
        head,
        base,
        merged,
        localTestDescription(base, mode === "master" ? "master" : "main"),
        agentReviewDescription(createHash("sha256").update("reviewed").digest("hex")),
      ]),
    );
    return spawnSync(
      "node",
      ["--require", stub, join(root, "kit/merge.mjs"), ...(audit ? ["--audit", base, merged] : ["9", head])],
      { cwd: dir, encoding: "utf8" },
    );
  };
  for (const mode of ["pass", "master", "merged", "retry-ci", "retry-decisions"]) {
    const r = invoke(mode);
    assert.equal(r.status, 0, mode + r.stderr);
    assert.equal(r.stdout.trim(), `MERGE pr merge 9 --repo o/r --squash --match-head-commit ${head}`);
  }
  for (const mode of [
    "old-target",
    "missing-title",
    "conflict",
    "unknown",
    "wrong-base",
    "dirty",
    "body",
    "changed",
    "local-test",
    "agent-review",
    "pending",
    "moved",
    "diff",
    "absent",
    "red",
    "old",
    "dispatch",
    "other",
    "skip",
    "missing-decisions",
    "skip-decisions",
    "offline",
    "race",
  ]) {
    const r = invoke(mode);
    assert.equal(r.status, 1, mode);
    assert.doesNotMatch(r.stdout, /MERGE/, mode);
  }
  for (const mode of [
    "pass",
    "merged",
    "retry-ci",
    "retry-decisions",
    "old-target",
    "missing-title",
    "conflict",
    "unknown",
    "wrong-base",
    "master",
    "direct",
    "local-test",
    // 手元で確かめたあと、マージされるまでに別の PR が main に入った
    "moved",
    "diff",
    "old",
    "dispatch",
    "other",
    "skip",
    "missing-decisions",
    "skip-decisions",
  ]) {
    const r = invoke(mode, true);
    assert.equal(
      r.status,
      ["pass", "master", "merged", "retry-ci", "retry-decisions"].includes(mode) ? 0 : 1,
      mode + r.stderr,
    );
    assert.doesNotMatch(r.stdout, /MERGE/);
  }
});

test("PR・main の検査と両エージェントのフックを登録する", () => {
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  for (const path of [".claude/settings.json", ".codex/hooks.json"]) {
    assert.match(read(path), /PreToolUse[^]*merge-gate\.mjs/);
    assert.match(read(path), /Stop[^]*stop-check\.mjs/);
  }
  const ci = read(".github/workflows/ci.yml");
  assert.match(
    ci,
    /pull_request:\s+branches: \[main, master\]\s+types: \[opened, reopened, synchronize, ready_for_review, edited\]/,
  );
  assert.ok(
    ci.includes(
      "run-name: ci ${{ github.event_name }} ${{ github.event.pull_request.number || github.sha }} ${{ github.base_ref || github.ref_name }}",
    ),
  );
  assert.match(ci, /push:\s+branches: \[main, master\]/);
  for (const condition of [
    "github.base_ref == github.event.repository.default_branch",
    "github.ref_name == github.event.repository.default_branch",
  ])
    assert.ok(ci.includes(condition));
  assert.match(ci, /node kit\/merge\.mjs --audit/);
  for (const cmd of ["node kit/run.mjs ciInstall", "node kit/run.mjs check", "node kit/run.mjs secrets"])
    assert.ok(ci.includes(`run: ${cmd}\n`));
});

// kit/verify.mjs の git・gh と、kit.config.json の commands の実行を差し替える。失敗させる段（fail）と、HEAD の
// local-test の記録（recorded。read-error なら gh が失敗し、broken なら JSON でない）は args.json で渡す。
// 書いた記録の状態と、実行したコマンドを順に出力する
const verifyStub = `
const cp = require("node:child_process");
const result = (stdout="",status=0)=>({stdout,status,stderr:""});
const { fail, recorded } = JSON.parse(require("node:fs").readFileSync(__dirname + "/args.json", "utf8"));
cp.spawnSync = (command,args)=>{
  const target="main";
  if (command==="git" && args[0]==="ls-remote" && args[1]==="--symref") return {status:0,stdout:"ref: refs/heads/"+target+"\\tHEAD\\n"};
  if (command==="git" && args[0]==="symbolic-ref") return {status:0,stdout:"refs/remotes/origin/"+target};
  if (command==="git" && args[0]==="remote") return {status:0,stdout:"https://github.com/o/r.git"};
  if (command==="gh" && args.includes("defaultBranchRef")) return {status:0,stdout:target};

  if(command==="git"){
    if(args[0]==="rev-parse") return result(args[1]==="HEAD"?"${head}":"${base}");
    if(["status","fetch","merge-base"].includes(args[0])) return result();
  }
  if(command==="gh"){
    if(args[0]==="repo") return result("o/r");
    if(args[0]==="pr") return result(JSON.stringify({number:9,baseRefName:fail==="wrong-base"?"master":"main",headRefOid:"${head}"}));
    if(args[0]==="api" && args[1]==="repos/o/r/commits/${head}/status" && args.length===2){
      if(recorded==="read-error") return result("",1);
      if(recorded==="broken") return result("<html>");
      return result(JSON.stringify({statuses:recorded==="none"?[]:[{context:"agent-review",state:"success",description:"x"},JSON.parse(recorded)]}));
    }
    if(args[1]==="repos/o/r/statuses/${head}" && args.includes("context=local-test")){
      const state=args.find(a=>a.startsWith("state=")).slice(6);
      console.log(state);
      return result("",state===fail?1:0);
    }
  }
  if(args.shell) {
    console.log(command);
    return result("",command===fail?1:0);
  }
  throw Error(command);
};
require("node:module").syncBuiltinESMExports();
`;

function setupVerify(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "verify-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = join(dir, "verify.cjs");
  writeFileSync(stub, verifyStub);
  // 動かすのは kit.config.json の commands のとおり（CI と同じ scripts を呼ぶことは test/check-definition.test.ts）
  const parsed = parseKitConfig(JSON.parse(readFileSync(join(root, "kit.config.json"), "utf8")));
  assert.ok("config" in parsed);
  const { install, test: all, secrets } = parsed.config.commands;
  const run = ({ fail = "", recorded = "none" }: { fail?: string; recorded?: string }, args: string[] = []) => {
    writeFileSync(join(dir, "args.json"), JSON.stringify({ fail, recorded }));
    const r = spawnSync("node", ["--require", stub, join(root, "kit/verify.mjs"), ...args], {
      cwd: root,
      encoding: "utf8",
    });
    return { ...r, lines: r.stdout.trim().split(/\r?\n/).filter(Boolean) };
  };
  return { run, steps: ["pending", install, all, secrets, "success"] };
}

test("verify は依存導入前に前回の合格を pending に戻し、全検査の成功後だけ success にする", (t) => {
  const { run, steps } = setupVerify(t);
  for (const fail of steps.slice(0, -1).concat("")) {
    const r = run({ fail });
    assert.equal(r.status, fail ? 1 : 0, r.stderr);
    assert.deepEqual(r.lines.slice(0, steps.length), fail ? steps.slice(0, steps.indexOf(fail) + 1) : steps);
  }
});

test("verify は HEAD が同じ main の上で合格済みなら省き、そうでなければ・--force なら全部を行う", (t) => {
  const { run, steps } = setupVerify(t);
  const status = (state: string, main = base) =>
    JSON.stringify({
      context: "local-test",
      state,
      description: localTestDescription(main),
    });

  assert.equal(run({ fail: "wrong-base" }).status, 1);
  const skipped = run({ recorded: status("success") });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.ok(!steps.some((s) => skipped.lines.includes(s)), skipped.stdout);
  assert.match(skipped.stdout, /合格済み[^]*--force/);

  for (const recorded of [
    "none",
    "read-error",
    "broken",
    status("failure"),
    status("pending"),
    status("error"),
    status("success", merged),
  ]) {
    const r = run({ recorded });
    assert.equal(r.status, 0, recorded + r.stderr);
    assert.deepEqual(r.lines.slice(0, steps.length), steps, recorded);
  }

  const forced = run({ recorded: status("success") }, ["--force"]);
  assert.equal(forced.status, 0, forced.stderr);
  assert.deepEqual(forced.lines.slice(0, steps.length), steps);
});
