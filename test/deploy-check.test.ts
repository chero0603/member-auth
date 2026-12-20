// デプロイの前の確かめ（kit/deploy-check.mjs）。git・gh の呼び出しを差し替え、どの欠けでも 0 以外で止まることを確かめる。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const root = fileURLToPath(new URL("../", import.meta.url));
const head = "a".repeat(40);
const other = "b".repeat(40);

// mode ごとに 1 か所だけ欠けさせる。pass はすべてそろっている
const mock = `
const cp=require("node:child_process");
const mode=require("node:fs").readFileSync(__dirname+"/mode","utf8");
let polls=0;
require("node:timers/promises").setTimeout=async()=>{};
const ok={status:"completed",conclusion:"success"};
const out=(stdout,status=0)=>({status,stdout,stderr:status?"失敗":""});
cp.spawnSync=(cmd,args)=>{
  const target=mode==="master"?"master":"main";
  if (cmd==="git" && args[0]==="ls-remote" && args[1]==="--symref") return {status:0,stdout:"ref: refs/heads/"+target+"\\tHEAD\\n"};
  if (cmd==="git" && args[0]==="symbolic-ref") return {status:0,stdout:"refs/remotes/origin/"+target};
  if (cmd==="git" && args[0]==="remote") return {status:0,stdout:"https://github.com/o/r.git"};
  if (cmd==="gh" && args.includes("defaultBranchRef")) return {status:0,stdout:target};

  if(cmd==="gh" && args[0]==="repo") return out("o/r");
  if(cmd===process.execPath && args[0].endsWith("deploy-pending.mjs") && args[1]==="${head}"){
    console.log("デプロイ要否を照合");
    return out("",mode==="unknown"?1:0);
  }
  if(cmd==="gh" && args[0]==="pr" && args[2]==="9") return out(JSON.stringify({
    state:"MERGED",baseRefName:target,headRefOid:"${other}",mergeCommit:{oid:mode==="wrong"?"${other}":"${head}"}
  }));
  if(cmd==="git"){
    if(args[0]==="status"){
      if(mode==="status-error") return out("",128);
      // 未追跡のファイルを出さない設定（status.showUntrackedFiles=no）でも、--untracked-files=all なら出る
      const all=args.includes("--untracked-files=all");
      return out(mode==="dirty"?" M src/app.ts\\n":mode==="untracked"&&all?"?? migrations/0009_new.sql\\n":"");
    }
    if(args[0]==="fetch") return out("",mode==="offline"?1:0);
    if(args[0]==="rev-parse") return out(args[1]==="HEAD"?"${head}":mode==="behind"?"${other}":"${head}");
  }
  if(cmd==="gh" && args[0]==="api"){
    const url=args[1];
    if(url.includes("/workflows/ci.yml/runs?")){
      if(mode==="gh") return out("",1);
      if(!url.includes("event=push") || !url.includes("branch="+target+"&") || !url.includes("head_sha=${head}")) return out("",1);
      polls++;
      if(mode==="absent" || (mode==="wait" && polls===1)) return out(JSON.stringify({workflow_runs:[]}));
      const run={id:7,run_attempt:1,head_sha:"${head}",event:"push",head_branch:target,...ok};
      if(mode==="running" || (mode==="wait" && polls===2)) Object.assign(run,{status:"in_progress",conclusion:null});
      if(mode==="red") run.conclusion="failure";
      if(mode==="cancelled") run.conclusion="cancelled";
      if(mode==="branch") run.head_branch="other";
      if(mode==="quota") run.conclusion="action_required";
      if(mode==="manual") run.event="workflow_dispatch";
      return out(JSON.stringify({workflow_runs:[run]}));
    }
    if(url.endsWith("/runs/7/attempts/1/jobs")){
      const jobs=[{name:"ci",...ok,steps:["Install dependencies","Check code and tests","Check secrets"].map(name=>({name,...ok}))},
        {name:"audit",...ok,steps:[{name:"Verify merge evidence",...ok}]}];
      if(mode==="step") jobs[1].steps[0].conclusion="skipped";
      if(mode==="audit-skipped") jobs[1].conclusion="skipped";
      if(mode==="audit-missing") jobs.pop();
      if(mode==="ci-skipped") jobs[0].conclusion="skipped";
      if(mode==="ci-missing") jobs.shift();
      return out(JSON.stringify({jobs}));
    }
  }
  throw Error(cmd+" "+args.join(" "));
};
require("node:module").syncBuiltinESMExports();
`;

test("デプロイの前に、手元が最新の main と同じで、その main の ci・audit が成功しているときだけ通す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "mock.cjs"), mock);
  const run = (mode: string, ...args: string[]) => {
    writeFileSync(join(dir, "mode"), mode);
    return spawnSync("node", ["--require", join(dir, "mock.cjs"), join(root, "kit/deploy-check.mjs"), ...args], {
      cwd: root,
      encoding: "utf8",
    });
  };
  const after = ["--after-merge", "9", other];
  for (const mode of ["wrong", "branch", "quota", "step", "red", "gh", "audit-missing", "ci-skipped", "manual"]) {
    const result = run(mode, ...after);
    assert.equal(result.status, 1, mode);
    assert.doesNotMatch(result.stdout, /デプロイ要否を照合/);
  }
  assert.equal(run("pass", "--after-merge", "9", head).status, 1);
  assert.equal(run("unknown", ...after).status, 1);
  assert.equal(run("running", ...after).status, 1);
  assert.equal(run("absent", ...after).status, 1);
  assert.equal(run("wait", ...after).status, 0);
  assert.match(run("master", ...after).stdout, /master .*ci・audit 成功/);
  const report = run("pass", ...after);
  assert.equal(report.status, 0, report.stderr);
  assert.ok(report.stdout.includes(head));
  assert.match(report.stdout, /デプロイ要否を照合/);
  const pass = run("pass");
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /aaaaaaa/);
  for (const mode of [
    "dirty",
    "offline",
    "behind",
    "gh",
    "absent",
    "running",
    "red",
    "cancelled",
    "manual",
    "audit-skipped",
    "audit-missing",
    "ci-skipped",
    "ci-missing",
    "status-error",
    "untracked",
  ]) {
    const r = run(mode);
    assert.equal(r.status, 1, mode);
    assert.match(r.stderr, /デプロイを止めました/, mode);
  }
});

test("npm run deploy は、DB の変更より前に確かめを行い、失敗したら先へ進まない", () => {
  const { deploy } = z
    .object({ scripts: z.object({ deploy: z.string() }) })
    .parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))).scripts;
  const steps = deploy.split(" && ");
  assert.equal(steps[0], "node kit/deploy-check.mjs");
  assert.ok(steps.length > 1 && steps.slice(1).every((step) => !step.includes("deploy-check")));
  assert.ok(!/[;|]/.test(deploy), "&& 以外でつなぐと、確かめが失敗しても先へ進む");
});
