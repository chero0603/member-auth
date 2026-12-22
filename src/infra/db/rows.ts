// D1 の行を受け取る場所。行はスキーマで検査してから返す（.first<T>() の型引数は検査されないため使わない）
import { z } from "zod";

/** 1 行。無ければ null */
export async function one<T>(stmt: D1PreparedStatement, schema: z.ZodType<T>): Promise<T | null> {
  const row = await stmt.first();
  return row === null ? null : schema.parse(row);
}

/** すべての行 */
export async function all<T>(stmt: D1PreparedStatement, schema: z.ZodType<T>): Promise<T[]> {
  const { results } = await stmt.all();
  return z.array(schema).parse(results);
}

/** SQLite の真偽値（0 / 1） */
export const flag = z.number().transform((n) => n !== 0);

/** ISO 8601 の文字列で持つ日時。無ければ null */
export const nullableDate = z
  .string()
  .nullable()
  .transform((v) => (v === null ? null : new Date(v)));
