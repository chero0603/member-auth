import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { z } from "zod";

test("負荷比較は同じ合成入力を使い、計測を足しても DB・配送回数と結果を変えない", () => {
  const output = execFileSync(
    "node",
    ["--permission", "--allow-fs-read=.", "scripts/measure-overhead.mjs", "--smoke"],
    { encoding: "utf8" },
  );
  const rows = z
    .array(
      z.object({
        mode: z.string(),
        scenario: z.string(),
        requests: z.number(),
        db: z.number(),
        mail: z.number(),
        errors: z.number(),
        logs: z.number(),
        bytes: z.number(),
        points: z.number(),
        p95: z.number().nonnegative(),
        p99: z.number().nonnegative(),
      }),
    )
    .parse(JSON.parse(output));
  assert.equal(rows.length, 12);
  for (const scenario of ["ok", "one", "failed", "batch"]) {
    const batch = scenario === "batch";
    const errors = scenario === "ok" ? 0 : scenario === "one" ? 1 : 100;
    for (const mode of ["none", "log", "both"]) {
      const row = rows.find((r) => r.scenario === scenario && r.mode === mode);
      assert.ok(row);
      assert.equal(row.requests, batch ? 10 : 100);
      assert.equal(row.db, batch ? 110 : 100);
      assert.equal(row.mail, 100);
      assert.equal(row.errors, errors);
      assert.equal(row.logs, mode === "none" ? 0 : batch ? 20 : errors);
      assert.equal(row.bytes > 0, row.logs > 0);
      assert.equal(row.points, !batch && mode === "both" ? 100 : 0);
      assert.ok(row.p99 >= row.p95);
    }
  }
});
