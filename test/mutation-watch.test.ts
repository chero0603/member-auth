// 週次の変異テストの見張り（kit/mutation-watch.ts）。gh run list の出力（失敗なら null）と今の時刻から、起票が要るかを決める。
import assert from "node:assert/strict";
import { test } from "node:test";
import { mutationWatch, mutationWatchStatus } from "../kit/mutation-watch.ts";

const now = new Date("2026-12-20T00:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const run = (conclusion: string, days: number, status = "completed") => ({
  event: "schedule",
  conclusion,
  status,
  createdAt: daysAgo(days),
  url: `https://example.test/runs/${days}`,
});
const watch = (...runs: object[]) => mutationWatch(JSON.stringify(runs), now);

test("main での最新の実行が成功で、8 日以内なら、起票は要らない（1）", () => {
  assert.deepEqual(watch(run("success", 1), run("failure", 8)), {
    code: 1,
    reason: "週次の変異テストは成功しているか、実行中",
  });
  // 日数は最後の成功から数える（それより古い失敗からではない）
  assert.equal(watch(run("success", 1), run("failure", 30)).code, 1);
  // 実行中の run は、終わるまで判定に使わない
  assert.equal(watch(run("", 0, "in_progress"), run("success", 7)).code, 1);
});

test("main での最新の実行が失敗・取り消し・時間切れなら、起票が要る（0）。理由に結果と run の URL を出す", () => {
  for (const conclusion of ["failure", "cancelled", "timed_out", "startup_failure"]) {
    const result = watch(run(conclusion, 1), run("success", 8));
    assert.equal(result.code, 0, conclusion);
    assert.match(result.reason, new RegExp(conclusion));
    assert.match(result.reason, /example\.test\/runs\/1/);
  }
});

test("8 日を超えて成功していなければ、起票が要る（定期の実行が止まった・動かない）", () => {
  const result = watch(run("success", 9));
  assert.equal(result.code, 0);
  assert.equal(result.reason, `週次の変異テストが 8 日を超えて成功していない（最後の成功: ${daysAgo(9)}）`);
  assert.equal(watch(run("", 0, "in_progress"), run("success", 10)).code, 0, "実行中でも、前の成功が古ければ知らせる");
});

test("まだ 1 度も成功していなければ、読んだ実行のうち最も古いものの作成から 8 日を超えたときだけ「8 日を超えて」とする", () => {
  // 時間切れのあと、流し直しが動いている（最初の実行から 8 日たっていない）: その結果を待つ
  assert.equal(watch(run("", 0, "in_progress"), run("cancelled", 0)).code, 1);
  assert.equal(watch(run("", 0, "queued"), run("failure", 3), run("cancelled", 8)).code, 1);
  // 最初の実行から 8 日を超えても成功が無い: 新しい実行が動いていても知らせる
  const result = watch(run("", 0, "in_progress"), run("failure", 3), run("cancelled", 9));
  assert.equal(result.code, 0);
  assert.match(result.reason, /8 日を超えて成功していない（最後の成功: 無し）/);
});

test("main でまだ 1 度も実行が終わっていなければ、起票しない（ワークフローを足した直後。最初の実行の途中も）", () => {
  assert.deepEqual(watch(), { code: 1, reason: "週次の変異テストは、main でまだ 1 度も実行が終わっていない" });
  assert.equal(watch(run("", 0, "in_progress")).code, 1);
  assert.equal(watch(run("", 0, "queued")).code, 1);
});

test("失敗の後に、より新しい実行が動いている・待っているなら、その結果を待つ（流し直し・同じ group での取り消し）", () => {
  assert.equal(watch(run("", 0, "in_progress"), run("failure", 1), run("success", 7)).code, 1);
  assert.equal(watch(run("", 0, "queued"), run("cancelled", 0), run("success", 7)).code, 1);
  // ただし、前の成功が 8 日より古ければ知らせる
  assert.equal(watch(run("", 0, "in_progress"), run("failure", 1), run("success", 9)).code, 0);
});

test("失敗を知らせる理由には、直した後に main で流し直すことを書く（流し直すまで、同じ失敗を知らせ続けるため）", () => {
  assert.match(watch(run("failure", 1)).reason, /gh workflow run mutation --ref main/);
});

test("gh が失敗したか、出力の形が違えば、無いと言い切れない（2）", () => {
  assert.deepEqual(mutationWatch(null, now), { code: 2, reason: "週次の変異テストの実行を調べられなかった" });
  assert.equal(mutationWatch("{", now).code, 2);
  assert.equal(mutationWatch(JSON.stringify([{ conclusion: 1 }]), now).code, 2);
  // 作成の時刻が読めても、ほかの項目のどれか 1 つでも文字列でなければ、形が違う
  for (const key of ["conclusion", "status", "createdAt", "url"]) {
    const broken = { ...run("failure", 1), [key]: key === "createdAt" ? Date.parse(daysAgo(1)) : 1 };
    assert.equal(watch(broken).code, 2, key);
  }
});

test("ワークフローがあれば、main での実行（定期・手動）を新しい順に読んで判定する。無いプロジェクトでは gh を呼ばずに見張らない", () => {
  const calls: string[][] = [];
  const gh = (args: string[]) => {
    calls.push(args);
    return JSON.stringify([run("failure", 1)]);
  };
  assert.deepEqual(mutationWatchStatus(false, gh, now), {
    code: 1,
    reason: "週次の変異テストのワークフローが無いので見張らない",
  });
  assert.equal(calls.length, 0);
  assert.equal(mutationWatchStatus(true, gh, now).code, 0);
  assert.deepEqual(calls, [
    [
      "run",
      "list",
      "--workflow",
      "mutation.yml",
      "--branch",
      "main",
      "--limit",
      "20",
      "--json",
      "event,conclusion,status,createdAt,url",
    ],
  ]);
  assert.equal(mutationWatchStatus(true, () => null, now).code, 2);
});

test("手動で成功しても、定期起動が8日を超えて止まれば知らせる", () => {
  const manual = { ...run("success", 0), event: "workflow_dispatch" };
  assert.equal(watch(manual, { ...run("success", 9), event: "schedule" }).code, 0);
  assert.equal(watch(manual, { ...run("failure", 7), event: "schedule" }).code, 1);
  assert.equal(watch(manual, { ...run("failure", 9), event: "workflow_dispatch" }).code, 0);
  assert.equal(watch(manual).code, 1);
});

test("直近20件が手動でも定期起動を別に確認する", () => {
  const recent = JSON.stringify(
    Array.from({ length: 20 }, () => ({ ...run("success", 1), event: "workflow_dispatch" })),
  );
  const check = (schedule: string | null) =>
    mutationWatchStatus(true, (args) => (args.includes("schedule") ? schedule : recent), now).code;
  assert.equal(check(JSON.stringify([run("success", 9)])), 0);
  assert.equal(check(JSON.stringify([run("success", 7)])), 1);
  assert.equal(check(null), 2);
  assert.equal(check("[]"), 0);
});

test("既定が master の場合は照会も再実行の案内も master を使う", () => {
  const result = mutationWatchStatus(
    true,
    (args) => {
      assert.equal(args[args.indexOf("--branch") + 1], "master");
      return JSON.stringify([run("failure", 1)]);
    },
    now,
    "master",
  );
  assert.match(result.reason, /--ref master/);
});
