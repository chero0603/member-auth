import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { httpStatus, iconKey, isLogEvent, logOperations } from "../src/domain/log.ts";
import { createLogger } from "../src/infra/log.ts";
import { iconStore } from "../src/infra/icons.ts";
import { memoryR2, fakeImages } from "./icons.ts";

test("並行処理と子の分離、許可項目、要約", async () => {
  const lines: string[] = [];
  const write = (line: string) => {
    lines.push(line);
  };
  const a = createLogger("http", write);
  const b = createLogger("cron", write);
  const child = a.background();
  const event = { event: "http.failed", http_status: 500, secret: "秘密".repeat(1000) } satisfies {
    event: "http.failed";
    http_status: number;
    secret: string;
  };
  await Promise.all(
    [a, b, child].map(async (log) => {
      log.emit(event);
      await Promise.resolve();
      log.emit(event);
      log.finish();
    }),
  );
  assert.equal(lines.length, 6);
  for (const line of lines) {
    assert.ok(new TextEncoder().encode(line).length <= 1024);
    assert.doesNotMatch(line, /秘密|secret/);
  }
  const ids = lines.map((line) => /"operation_id":"([^"]+)"/.exec(line)?.[1]);
  assert.ok(ids[0]);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(ids[0], ids[2]);
  assert.match(lines[2] ?? "", /background/);
  assert.match(lines[3] ?? "", /log.summary/);
});

test("UTF-8 で 1 KiB を超える候補は log.oversize に縮める", () => {
  const lines: string[] = [];
  // 通常の固定項目では上限に届かないので、時計の出力だけを長い多バイト文字列にする。
  const time = new Date();
  time.toISOString = () => "時".repeat(280);
  const log = createLogger(
    "http",
    (line) => lines.push(line),
    () => time,
  );
  log.emit({ event: "account.delete_failed", upstream_status: 503 });
  assert.equal(lines.length, 1);
  const line = lines[0] ?? "";
  assert.ok(new TextEncoder().encode(line).length <= 1024);
  assert.match(line, /"event":"log\.oversize"/);
  assert.doesNotMatch(line, /upstream_status|account\.delete_failed/);
});

test("出力障害でも継続する", () => {
  const log = createLogger("http", () => {
    throw Error("offline");
  });
  log.emit({ event: "config.invalid" });
  log.finish();
});

test("未定義イベントと不正な状態を除外し、復旧キーは通常枠とは別に記録する", () => {
  const lines: string[] = [];
  const log = createLogger("http", (line) => lines.push(line));
  Reflect.apply(log.emit, undefined, [{ event: "toString", secret: "秘密" }]);
  log.emit({ event: "account.delete_failed", upstream_status: 999 });
  log.emit({ event: "signup.finish_failed" });
  log.emit({ event: "signup.complete_failed" });
  log.emit({ event: "icon.draft_delete_failed" });
  log.emit({ event: "icon.preview_failed" });
  const key = "k".repeat(43);
  log.publicDeleteFailed(key);
  log.publicDeleteFailed(key);
  log.publicDeleteFailed("秘密");
  log.finish(503);
  assert.equal(lines.length, 8);
  assert.doesNotMatch(lines.join(""), /秘密|toString|upstream_status|icon\.preview_failed|http\.failed/);
  assert.equal(lines.filter((line) => line.includes(key)).length, 2);
  assert.match(lines.at(-1) ?? "", /"suppressed":1/);
});

test("応答だけの5xxも一度だけ記録する", () => {
  const lines: string[] = [];
  const write = (line: string) => lines.push(line);
  createLogger("http", write).finish(404);
  createLogger("http", write).finish(502);
  const log = createLogger("http", write);
  log.emit({ event: "http.failed", http_status: 500 });
  log.finish(500);
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /"http_status":502/);
});
test("R2 で削除できない下書きのキーは形式が正しくても出さない", async () => {
  const r2 = memoryR2();
  r2.faults.delete = true;
  const lines: string[] = [];
  const icons = iconStore(
    r2.binding,
    fakeImages().binding,
    createLogger("http", (line) => lines.push(line)),
  );
  const key = "d".repeat(43);
  assert.equal(await icons.remove(key, true), false);
  assert.match(lines.join(""), /icon\.draft_delete_failed/);
  assert.ok(!lines.join("").includes(key));
});

test("HTTP の状態コードは 100〜599 の整数だけを記録する", () => {
  assert.deepEqual([100, 503, 599].map(httpStatus), [100, 503, 599]);
  assert.deepEqual([99, 600, 500.5, Number.NaN].map(httpStatus), [undefined, undefined, undefined, undefined]);
});

test("公開画像の復旧キーは 43 文字の URL 安全な文字のときだけ残す", () => {
  const key = "aZ09_-".repeat(7) + "x";
  assert.equal(iconKey(key), key);
  for (const bad of [key.slice(1), key + "x", "+".repeat(43), "a".repeat(42) + "/", "会員@example.jp"]) {
    assert.equal(iconKey(bad), undefined);
  }
});

test("記録するのは定めたイベントだけで、どれも処理名を持つ", () => {
  assert.equal(isLogEvent("code.send_failed"), true);
  for (const bad of ["toString", "__proto__", "hasOwnProperty", "code.send", ""]) {
    assert.equal(isLogEvent(bad), false);
  }
  for (const [event, operation] of Object.entries(logOperations)) {
    assert.match(operation, /^[a-z]+(\.[a-z_]+)?$/, event);
    const area = event.split(".")[0] ?? "";
    if (!["http", "config", "cleanup"].includes(area)) assert.ok(operation.startsWith(`${area}.`), event);
  }
});
