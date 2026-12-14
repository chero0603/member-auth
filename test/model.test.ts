// 仕様の総当たりの確かめの道具（test/model.ts）。答えの分かっている小さなモデルで確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Event, explore } from "./model.ts";

/** 5 と 3 の容器で水を量る。4 を量る最短の手順は 6 手と分かっている */
type Jugs = { five: number; three: number };
const jugs: Event<Jugs>[] = [
  { name: "5 を満たす", next: (s) => ({ ...s, five: 5 }) },
  { name: "3 を満たす", next: (s) => ({ ...s, three: 3 }) },
  { name: "5 を空ける", next: (s) => ({ ...s, five: 0 }) },
  { name: "3 を空ける", next: (s) => ({ ...s, three: 0 }) },
  {
    name: "5 から 3 へ",
    next: ({ five, three }) => {
      const moved = Math.min(five, 3 - three);
      return { five: five - moved, three: three + moved };
    },
  },
  {
    name: "3 から 5 へ",
    next: ({ five, three }) => {
      const moved = Math.min(three, 5 - five);
      return { five: five + moved, three: three - moved };
    },
  },
];
const empty: Jugs = { five: 0, three: 0 };

test("不変条件が破れるなら、最短の手順を返す", () => {
  const { trace } = explore(empty, jugs, (s) => s.five !== 4, 10);
  assert.deepEqual(trace, ["5 を満たす", "5 から 3 へ", "3 を空ける", "5 から 3 へ", "5 を満たす", "5 から 3 へ"]);
  assert.deepEqual(explore(empty, jugs, () => false, 10).trace, [], "始めから破れている");
});

test("破れなければ null を返し、取りうる状態をすべてたどったことを知らせる", () => {
  // どちらかが空か満杯の状態だけを取りうる（16 通り）
  assert.deepEqual(
    explore(empty, jugs, (s) => s.five + s.three <= 8, 20),
    { trace: null, states: 16, exhausted: true },
  );
});

test("depth より長い手順は調べず、すべてはたどっていないことを知らせる", () => {
  const r = explore(empty, jugs, (s) => s.five !== 4, 5);
  assert.equal(r.trace, null);
  assert.equal(r.exhausted, false);
});

test("今の状態で起きない出来事（null）は、手順に入れない", () => {
  const once: Event<{ n: number }>[] = [{ name: "1 回だけ", next: (s) => (s.n === 0 ? { n: 1 } : null) }];
  assert.deepEqual(
    explore({ n: 0 }, once, () => true, 5),
    { trace: null, states: 2, exhausted: true },
  );
});
