// 新規登録の完了の仕様を総当たりで確かめる（#186 の試行）。docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」
// から起こしたモデルで、2 つの画面（2 つの端末か、同じ Cookie の 2 つのタブ）の完了・取り消し・期限切れが、どの順で
// 起きても、「同じ本人から会員は 1 人まで」「完了・取り消し・期限切れの後は完了できない」が成り立つかを調べる。
// 完了の処理は、会員を作る前に途中の情報を受け取り、先に受け付けた方だけを有効にする（#197）。
//
// 実装（src/features/signup/routes.ts、src/infra/signup-completion.ts）を呼ばず、仕様と処理の順番だけを写したモデルなので、
// 実装の順番を変えたらここも直す（実物の処理に割り込ませる確かめは test/signup-race.test.ts）。同じ本人とは、メールアドレス・電話番号・LINE や Google のアカウントのどれかが同じこと
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Event, explore } from "./model.ts";

type Ended = "完了" | "取り消し" | "期限切れ";
/** 登録の途中の情報（Cookie が指す）。email は確かめたメールアドレス、account は LINE・Google のアカウント */
type Pending = { email: string; account: string | null; status: "途中" | "受け取り済み" | Ended };
/** 会員。screen は作った画面。ready は、ログイン方法まで付いて使えること */
type User = { screen: number; email: string; phone: string; account: string | null; ready: boolean };
/** 完了の処理がどこまで進んだか。途中の情報を読んだ → 受け取った（受け付けた） → 同じアカウントの会員がいないと確かめた → 会員を作った → ログイン方法を付けた */
type Progress = "待ち" | "読んだ" | "受け付けた" | "確かめた" | "会員を作った" | "ログイン方法を付けた";
type State = {
  pending: Pending[];
  /** 画面ごとの、開いている登録（pending の番号）、入力した電話番号、進み具合 */
  screens: { cookie: number; phone: string; at: Progress }[];
  users: User[];
  /** 終わった登録から会員を作ったか（不変条件だけが見る） */
  late: Ended | null;
};

type Guard = "email" | "phone" | "account";
/** 仕様が頼っている守り。わざと外して、不変条件が破れることを確かめる */
type Rules = {
  /** D1 の一意の制約。account は、LINE・Google のアカウント 1 つにつき会員 1 人 */
  unique: Guard[];
  /** 途中の情報が無いか期限が過ぎていれば、受け付けない */
  refuseEnded: boolean;
  /** 会員を作る前に、途中の情報を 1 回だけ受け取る。受け取った後は、取り消しも期限切れも、ほかの画面の完了も効かない */
  claim: boolean;
};
const RULES: Rules = { unique: ["email", "phone", "account"], refuseEnded: true, claim: true };

const replace = <T>(list: T[], index: number, item: T) => list.map((x, i) => (i === index ? item : x));
const at = <T>(list: T[], index: number): T => list[index] ?? assert.fail(`${index} 番目が無い`);

/** 画面 i の完了の処理の、1 段ごとの進み方。途中にほかの画面の処理が割り込める */
function completion(i: number, rules: Rules): Event<State>[] {
  const step = (
    name: string,
    from: Progress,
    run: (s: State, p: Pending, screen: State["screens"][number]) => State,
  ): Event<State> => ({
    name: `画面 ${i + 1}: ${name}`,
    next: (s) => {
      const screen = at(s.screens, i);
      return screen.at === from ? run(s, at(s.pending, screen.cookie), screen) : null;
    },
  });
  const move = (s: State, to: Progress): State => ({
    ...s,
    screens: replace(s.screens, i, { ...at(s.screens, i), at: to }),
  });
  const mark = (s: State, status: Pending["status"]): State => {
    const { cookie } = at(s.screens, i);
    return { ...s, pending: replace(s.pending, cookie, { ...at(s.pending, cookie), status }) };
  };
  const held = rules.claim ? "受け取り済み" : "途中";
  /** 途中の情報を消して、処理を終える */
  const end = (s: State): State =>
    move(at(s.pending, at(s.screens, i).cookie).status === held ? mark(s, "完了") : s, "待ち");
  const taken = (s: State, guard: Guard, value: string) =>
    rules.unique.includes(guard) && s.users.some((u) => u[guard] === value);
  return [
    step("登録を送る", "待ち", (s, p) => (p.status === "途中" || !rules.refuseEnded ? move(s, "読んだ") : s)),
    step("途中の情報を受け取る", "読んだ", (s, p) => {
      if (!rules.claim) return move(s, "受け付けた");
      return p.status === "途中" ? move(mark(s, "受け取り済み"), "受け付けた") : move(s, "待ち");
    }),
    step("同じアカウントの会員を探す", "受け付けた", (s, p) =>
      p.account && s.users.some((u) => u.account === p.account) ? end(s) : move(s, "確かめた"),
    ),
    step("会員を作る", "確かめた", (s, p, { phone }) => {
      // 同じメールアドレスの会員がいれば、この登録は終える。同じ電話番号なら、直して送り直せるよう残す
      if (taken(s, "email", p.email)) return end(s);
      if (taken(s, "phone", phone)) return move(rules.claim ? mark(s, "途中") : s, "待ち");
      const user: User = { screen: i, email: p.email, phone, account: null, ready: p.account === null };
      const late = p.status === "途中" || p.status === "受け取り済み" ? s.late : p.status;
      return move({ ...s, users: [...s.users, user], late }, "会員を作った");
    }),
    step("ログイン方法を付ける", "会員を作った", (s, p) => {
      if (!p.account) return move(s, "ログイン方法を付けた");
      // 先に同じアカウントの会員ができていれば、いま作った会員を消して、この登録を終える
      if (taken(s, "account", p.account)) return end({ ...s, users: s.users.filter((u) => u.screen !== i) });
      const users = s.users.map((u) => (u.screen === i ? { ...u, account: p.account, ready: true } : u));
      return move({ ...s, users }, "ログイン方法を付けた");
    }),
    step("途中の情報を消す", "ログイン方法を付けた", (s) => end(s)),
  ];
}

/** 完了の処理が、ほかの出来事に割り込まれずに最後まで進むとき */
const atOnce = (i: number, rules: Rules): Event<State> => ({
  name: `画面 ${i + 1}: 登録を完了する`,
  next: (s) => completion(i, rules).reduce((state, event) => event.next(state) ?? state, s),
});

const ending = (cookie: number, status: Ended): Event<State> => ({
  name: `登録 ${cookie + 1}: ${status}`,
  next: (s) => {
    const p = at(s.pending, cookie);
    return p.status === "途中" ? { ...s, pending: replace(s.pending, cookie, { ...p, status }) } : null;
  },
});

const signup = (email: string, account: string | null = null): Pending => ({ email, account, status: "途中" });
/**
 * 始め方の組み合わせ（画面ごとに開いている登録と、入力した電話番号）。同じ本人が、2 つの画面で登録を進める。guards は、
 * 2 人目を止めている一意の制約（claim は、途中の情報を 1 回だけ受け取ることも止めている）。どの制約も、それだけが止める組み合わせがある（ほかの制約の陰に隠れて、確かめ漏れない）
 */
const SCENARIOS: {
  name: string;
  pending: Pending[];
  cookies: number[];
  phones: string[];
  guards: Guard[];
  claim?: true;
}[] = [
  {
    name: "2 つの端末で同じメール、別の電話番号",
    pending: [signup("a"), signup("a")],
    cookies: [0, 1],
    phones: ["1", "2"],
    guards: ["email"],
  },
  {
    name: "メールと LINE で、別のアドレス、同じ電話番号",
    pending: [signup("a"), signup("b", "line")],
    cookies: [0, 1],
    phones: ["1", "1"],
    guards: ["phone"],
  },
  {
    name: "2 つの端末で同じ LINE、別のアドレスと電話番号",
    pending: [signup("a", "line"), signup("b", "line")],
    cookies: [0, 1],
    phones: ["1", "2"],
    guards: ["account"],
  },
  {
    name: "LINE と Google で、同じアドレス、別の電話番号",
    pending: [signup("a", "line"), signup("a", "google")],
    cookies: [0, 1],
    phones: ["1", "2"],
    guards: ["email"],
  },
  {
    name: "同じ Cookie の 2 つのタブで、別の電話番号",
    pending: [signup("a", "line")],
    cookies: [0, 0],
    phones: ["1", "2"],
    guards: ["email", "account"],
    claim: true,
  },
];
type Scenario = (typeof SCENARIOS)[number];

const DEPTH = 40;
const check = (scenario: Scenario, events: Event<State>[], holds: (s: State) => boolean) =>
  explore<State>(
    {
      pending: scenario.pending,
      screens: scenario.cookies.map((cookie, i) => ({ cookie, phone: at(scenario.phones, i), at: "待ち" })),
      users: [],
      late: null,
    },
    [...events, ...scenario.pending.flatMap((_, i) => [ending(i, "取り消し"), ending(i, "期限切れ")])],
    holds,
    DEPTH,
  );
/** 不変条件が破れる手順。見つからなければ空 */
const counterexample = (...args: Parameters<typeof check>) => check(...args).trace ?? [];
const interleaved = (rules = RULES) => [0, 1].flatMap((i) => completion(i, rules));
const whole = (rules = RULES) => [0, 1].map((i) => atOnce(i, rules));

/** 使える会員は 1 人まで。どの画面の処理も終わったら、ログイン方法の無い会員は残っていない */
const oneMember = (s: State) =>
  s.users.filter((u) => u.ready).length <= 1 &&
  (s.screens.some((screen) => screen.at !== "待ち") || s.users.every((u) => u.ready));
const notLate = (s: State) => s.late === null;

for (const scenario of SCENARIOS) {
  test(`${scenario.name}: 処理がどう重なっても、同じ本人から会員は 1 人まで`, (t) => {
    let created = 0;
    const r = check(scenario, interleaved(), (s) => {
      created += s.users.length;
      return oneMember(s);
    });
    t.diagnostic(`${r.states} 状態`);
    assert.deepEqual({ trace: r.trace, exhausted: r.exhausted }, { trace: null, exhausted: true });
    assert.ok(created > 0, "会員を作れる手順がある");
  });

  test(`${scenario.name}: 完了・取り消し・期限切れの後に送った登録は、完了できない`, () => {
    const r = check(scenario, whole(), notLate);
    assert.deepEqual({ trace: r.trace, exhausted: r.exhausted }, { trace: null, exhausted: true });
  });

  const guards = [...scenario.guards, ...(scenario.claim ? ["受け取り"] : [])].join("・");
  test(`${scenario.name}: 守り（${guards}）が無ければ、会員が 2 人できる手順を見つける`, (t) => {
    const unique = RULES.unique.filter((guard) => !scenario.guards.includes(guard));
    const trace = counterexample(scenario, interleaved({ ...RULES, unique, claim: !scenario.claim }), oneMember);
    t.diagnostic(trace.join(" → "));
    assert.equal(trace.filter((name) => name.endsWith("会員を作る")).length, 2);
  });
}

test("終わった登録を断らず、途中の情報も受け取らなければ、終わった後に完了できる手順を見つける", (t) => {
  for (const scenario of SCENARIOS) {
    const trace = counterexample(scenario, whole({ ...RULES, refuseEnded: false, claim: false }), notLate);
    t.diagnostic(`${scenario.name}: ${trace.join(" → ")}`);
    assert.equal(trace.length, 2);
  }
});

test("登録を送った処理の途中で、取り消しや期限切れがどう重なっても、その後に会員ができることはない", (t) => {
  for (const scenario of SCENARIOS) {
    const r = check(scenario, interleaved(), notLate);
    assert.deepEqual({ trace: r.trace, exhausted: r.exhausted }, { trace: null, exhausted: true });
    // 途中の情報を受け取らずに作ると、取り消した後に会員ができる（#197 の不具合）
    const trace = counterexample(scenario, interleaved({ ...RULES, claim: false }), notLate);
    t.diagnostic(`${scenario.name}: ${trace.join(" → ")}`);
    assert.deepEqual(trace.slice(-2), ["登録 1: 取り消し", "画面 1: 会員を作る"]);
  }
});
