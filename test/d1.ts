// D1 の代わりに、メモリ上の SQLite（本番と同じ migrations/ を当てる）を使う。画面まで動かすテストは test/app.ts から、DB の
// 読み書きだけのテストは直接使う
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { z } from "zod";

const migrations = new URL("../migrations/", import.meta.url);

/** D1 に問い合わせる直前に呼ぶ。待つと、その問い合わせの前に、ほかの処理を割り込ませられる（D1 も問い合わせのあいだに割り込める） */
type Before = (sql: string) => Promise<void> | void;

/** メモリ上の SQLite を、アプリと Better Auth が使う範囲の D1 の形にする */
function d1(db: DatabaseSync, before: Before) {
  const run = (sql: string, values: SQLInputValue[]) => {
    const total = () => Number(db.prepare("SELECT total_changes() AS n").get()?.["n"]);
    const start = total();
    const results = db.prepare(sql).all(...values);
    return { success: true, results, meta: { changes: total() - start } };
  };
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    // D1 は真偽値も受け取る
    bind: (...next: (SQLInputValue | boolean)[]) =>
      prepare(
        sql,
        next.map((v) => (typeof v === "boolean" ? Number(v) : v)),
      ),
    now: () => run(sql, values),
    all: async () => {
      await before(sql);
      return run(sql, values);
    },
    run: async () => {
      await before(sql);
      return run(sql, values);
    },
    first: async () => {
      await before(sql);
      return run(sql, values).results[0] ?? null;
    },
  });
  return {
    prepare: (sql: string) => prepare(sql),
    // Better Auth は、exec があることで D1 と見分ける
    exec: (sql: string) => db.exec(sql),
    /** まとめて流す。1 つのトランザクションなので、途中には割り込めない */
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      await before("BEGIN");
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.now());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

/** 空の DB を作る。db で中身を直接見て、hook.before で問い合わせの前に割り込む。アプリには binding を渡す */
export function memoryD1() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(file, migrations), "utf8"));
  const hook: { before: Before } = { before: () => {} };
  return { db, hook, binding: z.custom<D1Database>().parse(d1(db, (sql) => hook.before(sql))) };
}
