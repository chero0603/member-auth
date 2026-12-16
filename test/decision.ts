// 通常は node:test に登録。変異の計測中だけ同じ判定を集め、順に実行する。
import { AssertionError } from "node:assert";
import { AsyncLocalStorage } from "node:async_hooks";
import { mock, test, type TestContext } from "node:test";

export type DecisionContext = Pick<TestContext, "mock">;
type Case = { name: string; check: (context: DecisionContext) => void | Promise<void> };
const collecting = new AsyncLocalStorage<Case[]>();

export function decision(name: string, check: Case["check"]) {
  const cases = collecting.getStore();
  if (cases) cases.push({ name, check });
  else void test(name, check);
}

export async function collect(load: () => Promise<unknown>) {
  const cases: Case[] = [];
  await collecting.run(cases, load);
  if (!cases.length) throw new Error("判定が 0 件です");
  return cases;
}

export async function evaluate(cases: Case[], target?: string) {
  for (const { name, check } of cases) {
    try {
      await check({ mock });
    } catch (error) {
      if (error instanceof AssertionError) return name;
      // 変異で null の確認などが消えると、判定そのものが例外を投げることがある。
      if (target && error instanceof Error && error.stack?.includes(target)) return name + ": " + error.message;
      throw error;
    } finally {
      mock.reset();
    }
  }
  return undefined;
}
