// 実行条件と結果の読み方は docs/overhead.md。実サービスの接続先や認証情報は受け取らない。
import assert from "node:assert/strict";
import { memoryD1 } from "../test/d1.ts";
import { throttleStore } from "../src/infra/db/throttle.ts";
import { createLogger } from "../src/infra/log.ts";
import { securityMetrics } from "../src/infra/security-metrics.ts";
import { enqueueMail, sendPendingMails } from "../src/infra/notification-outbox.ts";
import { sendEmailCode } from "../src/usecases/send-code.ts";

assert.equal(process.permission?.has("net"), false, "--permission --allow-fs-read=. で通信を禁止してください");
const noop = () => {};
const silent = { emit: noop, finish: noop };
const modes = ["none", "log", "both"];
const scenarios = ["ok", "one", "failed", "batch"];

async function measure(scenario, parallel, mode, round, size) {
  const batch = scenario === "batch";
  const requests = batch ? size / 10 : size;
  const { db, hook, binding } = memoryD1();
  const store = throttleStore(binding);
  // 各レーンに10通を用意し、時計を進めて同じ10通を再試行する。準備の書き込みは除く。
  const start = Date.UTC(2026, 0, 1);
  if (batch) {
    for (let i = 0; i < parallel * 10; i++) {
      await enqueueMail(binding, { to: "test@example.invalid", subject: "test", text: "test" }, new Date(start));
    }
  }
  const counters = { db: 0, mail: 0, errors: 0, logs: 0, bytes: 0, points: 0 };
  hook.before = () => {
    counters.db++;
  };
  const dataset = {
    writeDataPoint() {
      counters.points++;
    },
  };
  function write(line) {
    counters.logs++;
    counters.bytes += Buffer.byteLength(line);
  }
  async function rejectMail() {
    counters.mail++;
    counters.errors++;
    throw new Error("synthetic");
  }
  async function acceptMail() {
    counters.mail++;
  }
  const times = [];
  const cpu = process.cpuUsage();
  const begin = performance.now();
  await Promise.all(
    Array.from({ length: parallel }, async (_, lane) => {
      for (let i = lane; i < requests; i += parallel) {
        const fail = scenario === "failed" || (scenario === "one" && i % 100 === 0);
        const t = performance.now();
        const log = mode === "none" ? silent : createLogger(batch ? "cron" : "http", write);
        if (batch) {
          await sendPendingMails(binding, rejectMail, new Date(start + Math.floor(i / parallel) * 3600000), log);
        } else {
          const count = mode === "both" ? securityMetrics(dataset, "local", log.emit)("member") : noop;
          const result = await sendEmailCode(
            store,
            `u${i}@example.invalid`,
            `local-${i}`,
            fail ? rejectMail : acceptMail,
            log.emit,
            "entered",
            count,
          );
          assert.equal(result.kind, fail ? "error" : "sent");
        }
        log.finish();
        times.push(performance.now() - t);
      }
    }),
  );
  const elapsed = performance.now() - begin;
  const used = process.cpuUsage(cpu);
  db.close();
  times.sort((a, b) => a - b);
  const percentile = (p) => times[Math.ceil((times.length * p) / 100) - 1];
  assert.equal(counters.mail, size);
  assert.equal(counters.errors, scenario === "ok" ? 0 : scenario === "one" ? size / 100 : size);
  assert.equal(counters.db, batch ? requests * 11 : requests);
  assert.equal(counters.points, !batch && mode === "both" ? size : 0);
  assert.equal(counters.logs, mode === "none" ? 0 : batch ? requests * 2 : counters.errors);
  return {
    scenario,
    parallel,
    mode,
    round,
    requests,
    ...counters,
    p95: percentile(95),
    p99: percentile(99),
    cpu: (used.user + used.system) / 1000 / requests,
    rps: (requests * 1000) / elapsed,
  };
}

const smoke = process.argv.includes("--smoke");
const rows = [];
for (const parallel of smoke ? [1] : [1, 3, 10, 50]) {
  for (const scenario of scenarios) {
    if (!smoke) await measure(scenario, parallel, "both", 0, 1000);
    for (let round = 1; round <= (smoke ? 1 : 3); round++) {
      // 前後の偏りを抑えるため、3回の測定で各方式が先頭・中間・最後を一度ずつ担当する。
      for (let index = 0; index < modes.length; index++) {
        rows.push(await measure(scenario, parallel, modes[(round - 1 + index) % 3], round, smoke ? 100 : 10000));
      }
    }
  }
}
console.log(JSON.stringify(rows, null, 2));
