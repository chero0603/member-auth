// マージの関門の仕様を総当たりで確かめる（#186 の試行）。push・手元の確かめ・審査の記録・引き継ぎ・main が進む・マージが
// どの順で起きても、「マージが通るなら、その差分は審査済みで、今の main で確かめ済み」が成り立つか。判定は本物
// （kit/gate.ts と kit/mutation.ts）を呼び、git・GitHub と、kit/*.mjs が判定を呼ぶ順番だけをモデルにする。
//
// モデルに入れないもの: 確かめや審査の失敗（記録しないだけ）、審査せずに合格を記録すること（手順に頼っている。
// docs/dev-process.md「main を守っているものと、その限界」）、GitHub の画面からのマージ
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentReviewBlocker,
  agentReviewDescription,
  localTestBlocker,
  localTestDescription,
  verifyBlockers,
} from "../kit/gate.ts";
import { mutantsText, mutationBlocker } from "../kit/mutation.ts";
import { type Event, explore } from "./model.ts";

/** main の版。other は PR が触らないファイル、same は PR も変えるファイルの、変わった回数 */
type Main = { other: number; same: number };
/** コミット。PR の中身の版と、取り込んである main */
type Commit = { pr: number; main: Main };
type State = {
  main: Main;
  dirty: boolean;
  local: Commit;
  /** PR の最新のコミット */
  pushed: Commit;
  /** 走っている手元の確かめ（始めたときの HEAD と main） */
  verifying: { head: Commit; main: Main } | null;
  /** 最後に審査の入力を作ったコミット（pr-<番号>-mutants.txt の 1 行目） */
  mutants: string | null;
  /** 記録の説明（コミットごと） */
  localTest: Record<string, string>;
  agentReview: Record<string, string>;
  /** 本当に確かめた中身（コミットと main）と、本当に審査した差分。判定には使わず、不変条件だけが見る */
  verified: string[];
  reviewed: string[];
  /** 関門を通ったマージの命令（--match-head-commit のコミット） */
  passed: Commit | null;
  merged: { head: Commit; main: Main } | null;
};

const id = (c: Commit) => `pr${c.pr}-main${c.main.other}.${c.main.same}`;
const version = (m: Main) => `${m.other}.${m.same}`;
const contains = (c: Commit, m: Main) => version(c.main) === version(m);
/** 差分の指紋（kit/review-fingerprint.mjs）。変えたファイルの変更前後の中身で決まるので、触らないファイルでは変わらない */
const fingerprint = (c: Commit) => `${c.main.same}:${c.pr}`;
const add = (list: string[], item: string) => (list.includes(item) ? list : [...list, item].sort());
const put = (record: Record<string, string>, key: string, value: string) =>
  Object.fromEntries(Object.entries({ ...record, [key]: value }).sort(([a], [b]) => a.localeCompare(b)));
const recorded = (description: string | undefined) =>
  description === undefined ? undefined : { state: "success", description };

const start: Main = { other: 0, same: 0 };
const first: Commit = { pr: 1, main: start };
const initial: State = {
  main: start,
  dirty: false,
  local: first,
  pushed: first,
  verifying: null,
  mutants: null,
  localTest: {},
  agentReview: {},
  verified: [],
  reviewed: [],
  passed: null,
  merged: null,
};

type Gate = { localTestBlocker: typeof localTestBlocker; agentReviewBlocker: typeof agentReviewBlocker };
const real: Gate = { localTestBlocker, agentReviewBlocker };

const clean = (s: State) => !s.dirty && id(s.local) === id(s.pushed);
const mainMoves = (s: State, to: Main) => (to.other + to.same > 2 ? null : { ...s, main: to });

/** 作業と記録の出来事。PR の中身は 2 版、main は 2 回進むところまで */
const work = (gate: Gate): Event<State>[] => [
  { name: "編集する", next: (s) => (s.dirty || s.local.pr === 2 ? null : { ...s, dirty: true }) },
  {
    name: "コミットする",
    next: (s) => (s.dirty ? { ...s, dirty: false, local: { ...s.local, pr: s.local.pr + 1 } } : null),
  },
  { name: "push する", next: (s) => ({ ...s, pushed: s.local }) },
  { name: "main を取り込む", next: (s) => (s.dirty ? null : { ...s, local: { ...s.local, main: s.main } }) },
  { name: "main が進む（別のファイル）", next: (s) => mainMoves(s, { ...s.main, other: s.main.other + 1 }) },
  { name: "main が進む（同じファイル）", next: (s) => mainMoves(s, { ...s.main, same: s.main.same + 1 }) },
  {
    name: "手元の確かめを始める",
    next: (s) => {
      const blockers = verifyBlockers({
        dirty: s.dirty,
        head: id(s.local),
        prHead: id(s.pushed),
        containsMain: contains(s.local, s.main),
      });
      return blockers.length ? null : { ...s, verifying: { head: s.local, main: s.main } };
    },
  },
  {
    name: "手元の確かめが終わる",
    next: (s) => {
      if (!s.verifying) return null;
      const { head, main } = s.verifying;
      // 確かめているあいだに HEAD か作業ツリーが変わっていれば記録しない
      if (s.dirty || id(s.local) !== id(head)) return { ...s, verifying: null };
      return {
        ...s,
        verifying: null,
        localTest: put(s.localTest, id(head), localTestDescription(version(main))),
        verified: add(s.verified, `${id(head)}@${version(main)}`),
      };
    },
  },
  {
    name: "審査する",
    next: (s) => (clean(s) ? { ...s, mutants: id(s.local), reviewed: add(s.reviewed, fingerprint(s.local)) } : null),
  },
  {
    name: "審査の合格を記録する",
    next: (s) => {
      const text = s.mutants === null ? null : mutantsText(s.mutants, "", (t) => t);
      if (!clean(s) || mutationBlocker(text, id(s.local), [])) return null;
      const description = agentReviewDescription(fingerprint(s.local));
      return { ...s, agentReview: put(s.agentReview, id(s.local), description) };
    },
  },
  {
    name: "審査の合格を引き継ぐ",
    next: (s) => {
      const print = fingerprint(s.local);
      const from = Object.values(s.agentReview).some((d) => gate.agentReviewBlocker(recorded(d), print) === null);
      return clean(s) && from
        ? { ...s, agentReview: put(s.agentReview, id(s.local), agentReviewDescription(print)) }
        : null;
    },
  },
];

const passes = (gate: Gate, s: State) =>
  gate.localTestBlocker(recorded(s.localTest[id(s.pushed)]), version(s.main)) === null &&
  gate.agentReviewBlocker(recorded(s.agentReview[id(s.pushed)]), fingerprint(s.pushed)) === null;

/** 関門の判定と GitHub のマージが、続けて起きる（あいだに何も割り込まない）とき */
const atOnce = (gate: Gate): Event<State>[] => [
  {
    name: "マージする",
    next: (s) => (!s.merged && passes(gate, s) ? { ...s, merged: { head: s.pushed, main: s.main } } : null),
  },
];
/** 関門の判定のあと、GitHub がマージするまでに、ほかの出来事が割り込めるとき。push は --match-head-commit が止める */
const inTwoSteps = (gate: Gate): Event<State>[] => [
  { name: "関門を通る", next: (s) => (!s.passed && passes(gate, s) ? { ...s, passed: s.pushed } : null) },
  {
    name: "GitHub がマージする",
    next: (s) =>
      s.passed && !s.merged && id(s.passed) === id(s.pushed)
        ? { ...s, merged: { head: s.pushed, main: s.main } }
        : null,
  },
];

const reviewed = (s: State) => !s.merged || s.reviewed.includes(fingerprint(s.merged.head));
const verified = (s: State) =>
  !s.merged ||
  (contains(s.merged.head, s.merged.main) && s.verified.includes(`${id(s.merged.head)}@${version(s.merged.main)}`));

const DEPTH = 40;
/** マージした後の出来事は、マージで入った中身を変えないので、たどらない */
const untilMerged = (events: Event<State>[]) =>
  events.map((e): Event<State> => ({ ...e, next: (s) => (s.merged ? null : e.next(s)) }));
const check = (events: Event<State>[], holds: (s: State) => boolean) =>
  explore(initial, untilMerged(events), holds, DEPTH);
/** 不変条件が破れる手順。見つからなければ空 */
const counterexample = (events: Event<State>[], holds: (s: State) => boolean) => check(events, holds).trace ?? [];

test("どの順で起きても、マージが通るなら、その差分は審査済みで、今の main で確かめ済み", (t) => {
  let merges = 0;
  const r = check([...work(real), ...atOnce(real)], (s) => {
    if (s.merged) merges++;
    return reviewed(s) && verified(s);
  });
  t.diagnostic(`${r.states} 状態、うちマージ ${merges}`);
  assert.deepEqual({ trace: r.trace, exhausted: r.exhausted }, { trace: null, exhausted: true });
  assert.ok(merges > 0, "マージできる手順がある（何も通らないから破れない、ではない）");
});

test("関門が差分の指紋を比べなければ、審査していない差分がマージされる手順を見つける", (t) => {
  const broken: Gate = { ...real, agentReviewBlocker: (status) => (status ? null : "記録が無い") };
  const trace = counterexample([...work(broken), ...atOnce(broken)], reviewed);
  t.diagnostic(trace.join(" → "));
  assert.ok(trace.includes("審査の合格を引き継ぐ"));
  assert.equal(trace.at(-1), "マージする");
});

test("関門が main の版を比べなければ、今の main で確かめていない中身がマージされる手順を見つける", (t) => {
  const broken: Gate = { ...real, localTestBlocker: (status) => (status ? null : "記録が無い") };
  const trace = counterexample([...work(broken), ...atOnce(broken)], verified);
  t.diagnostic(trace.join(" → "));
  assert.ok(trace.some((name) => name.startsWith("main が進む")));
  assert.equal(trace.at(-1), "マージする");
});

// この隙間は、マージの後始末（kit/finish-branch.mjs）が検知して確かめ直す
test("残る隙間: 関門を通ってから GitHub がマージするまでに main が進むと、今の main で確かめていない中身が入る（審査は守られる）", (t) => {
  const events = [...work(real), ...inTwoSteps(real)];
  const trace = counterexample(events, verified);
  t.diagnostic(trace.join(" → "));
  assert.deepEqual(trace.slice(-3), ["関門を通る", "main が進む（別のファイル）", "GitHub がマージする"]);
  assert.equal(check(events, reviewed).trace, null);
});
