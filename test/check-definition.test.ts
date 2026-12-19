// 検査の定義が 1 つであること: 手元の確かめ（kit/verify.mjs が kit.config.json の commands で動かす）と、PR・main の CI
// （.github/workflows/ci.yml）が、同じ package.json の scripts を呼ぶ。e2e は手元の確かめだけで行う
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const config: unknown = JSON.parse(read("kit.config.json"));
const pkg: unknown = JSON.parse(read("package.json"));

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {};
const text = (v: unknown, name: string): string => {
  assert.equal(typeof v, "string", `${name} が無い`);
  return String(v);
};
const commands = record(record(config)["commands"]);
const scripts = record(record(pkg)["scripts"]);

/** npm で package.json の scripts を呼ぶコマンド（npm test、npm run [-s] <名前>）なら、その名前。ほかは null */
const scriptOf = (command: string): string | null => {
  if (command === "npm test") return "test";
  return /^npm run (?:-s )?([\w:-]+)$/.exec(command)?.[1] ?? null;
};

/** ci.yml の ci ジョブの工程（名前と run のコマンド。uses だけの工程は除く） */
const ciSteps = (() => {
  const yaml = read(".github/workflows/ci.yml");
  const start = yaml.indexOf("\n  ci:\n");
  assert.ok(start >= 0, "ci.yml に ci ジョブが無い");
  // 次のジョブ（インデント 2 の名前）までが ci ジョブ
  const rest = yaml.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  const job = next < 0 ? rest : rest.slice(0, next + 2);
  return [...job.matchAll(/- name: (.+)\n\s+run: (.+)\n/g)].map(([, name = "", run = ""]) => ({ name, run }));
})();
const ciRun = (name: string) => ciSteps.find((s) => s.name === name)?.run ?? assert.fail(`ci.yml に ${name} が無い`);

const ciCommand = (step: string, key: string) => {
  assert.equal(ciRun(step), "node kit/run.mjs " + key);
  return text(commands[key], key);
};

const checkScript = scriptOf(text(commands["check"], "commands.check"));
const secretsScript = scriptOf(text(commands["secrets"], "commands.secrets"));
const testScript = scriptOf(text(commands["test"], "commands.test"));

test("CI の検査と秘密の値の検査は、kit.config.json の commands.check・commands.secrets と同じ scripts を呼ぶ", () => {
  assert.ok(checkScript && secretsScript, "commands.check・commands.secrets は npm の scripts を呼ぶ");
  assert.equal(scriptOf(ciCommand("Check code and tests", "check")), checkScript);
  assert.equal(scriptOf(ciCommand("Check secrets", "secrets")), secretsScript);
  // CI は依存を lockfile のとおりに入れ直す（手元の commands.install は、要るときだけ npm ci する）
  assert.equal(ciCommand("Install dependencies", "ciInstall"), "npm ci");
  assert.deepEqual(
    ciSteps.map((s) => s.name),
    ["Install dependencies", "Check code and tests", "Check secrets"],
    "CI の検査はこの 3 つだけ（増やすときは、手元の確かめにも同じものがあるかをこのテストで確かめる）",
  );
});

test("手元の確かめの通しの確かめ（commands.test）は、CI と同じ検査の script を先に行い、そのあと e2e を行う", () => {
  assert.equal(testScript, "test");
  const parts = text(scripts["test"], "scripts.test").split(" && ");
  assert.equal(scriptOf(parts[0] ?? ""), checkScript, "最初は CI と同じ検査");
  const e2e = parts.slice(1);
  assert.deepEqual(e2e, ["node --no-warnings scripts/e2e.mjs"], "そのあとは e2e だけ");
});

test("e2e は手元の確かめだけで行い、CI の検査と軽量検査には入れない", () => {
  const e2e = /e2e/;
  for (const name of [checkScript, secretsScript, "check:static", "check:fast"]) {
    assert.doesNotMatch(text(scripts[name ?? ""], `scripts.${name}`), e2e, `scripts.${name}`);
  }
  for (const { name, run } of ciSteps) {
    assert.doesNotMatch(run, e2e, name);
    assert.notEqual(scriptOf(run), "test", `${name} は e2e を含む npm test を呼ばない`);
  }
  assert.doesNotMatch(read(".github/workflows/ci.yml"), /npm test|scripts\/e2e/);
});

test("PR・週次・手動は同じ判定を毎回すべて測る", () => {
  const ci = read(".github/workflows/ci.yml").split("\n  decisions:")[1]?.split("\n  audit:")[0] ?? "";
  const weekly = read(".github/workflows/mutation.yml");
  assert.match(ci, /if: github.event_name == 'pull_request'/);
  assert.match(ci, /name: Measure decisions\s+run: node kit\/run\.mjs decisions\s+timeout-minutes: 2/);
  assert.equal(commands["decisions"], "node scripts/measure-decisions.mjs");
  assert.match(weekly, /schedule:\s+- cron: "17 18 \* \* 6"/);
  assert.match(weekly, /workflow_dispatch:/);
  assert.match(weekly, /timeout-minutes: 8/);
  assert.match(weekly, /DECISION_REVERSE: "1"\s+run: node scripts\/measure-decisions.mjs/);
  assert.doesNotMatch(weekly, /--since|--recent|--all|gh run list|inputs.full/);
});
