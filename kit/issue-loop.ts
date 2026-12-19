// /issue-loop の進行条件（kit/project-status.mjs --ready --next が使う）。逐次（1 本ずつ）でも並列でも同じ条件で、着手できる
// Issue から次に任せるものを決める。何も読み書きしない

/** 作業中の本数の上限。逐次は 1 本ずつ、並列（--parallel）は 3 本まで */
const SEQUENTIAL_LIMIT = 1;
const PARALLEL_LIMIT = 3;

/** 起動役の今の状態: 作業中の番号と、一度任せた番号（作業中・止まった・終わったもの） */
export type LoopState = { running: number[]; assigned: number[] };

/**
 * 着手できる Issue（ready。kit/project-status.mjs --ready の順）から、次に任せる番号を、その順のまま返す。
 * 一度任せた番号は、止まって Status が Todo のまま残っていても除く（同じ Issue を二度任せないため）。
 * 作業中のものも除き、作業中と合わせて limit 本を超えない分だけ返す
 */
export function nextAssignments(ready: number[], state: LoopState, limit: number): number[] {
  const taken = new Set([...state.running, ...state.assigned]);
  const slots = Math.max(0, limit - new Set(state.running).size);
  return [...new Set(ready)].filter((n) => !taken.has(n)).slice(0, slots);
}

/** --ready --next の引数の読み取り結果。only は、人が番号を選んだときだけ（その中から選ぶ） */
export type NextOptions = LoopState & { limit: number; only: number[] | null };

/** 「1,2,3」の形の番号の並び。空（最初の回の --assigned など）は、allowEmpty なら空の並び。形が違えば null */
const numbers = (value: string | undefined, allowEmpty: boolean) => {
  if (value === "" && allowEmpty) return [];
  return value !== undefined && /^\d+(,\d+)*$/.test(value) ? value.split(",").map(Number) : null;
};

/**
 * kit/project-status.mjs --ready --next に続く引数（[--parallel] [--assigned <番号,…>] [--running <番号,…>] [--only <番号,…>]。--assigned と --running は空でもよい）。
 * 知らない引数、同じ引数の繰り返し、番号の並びでない値があれば null
 */
export function parseNextArgs(args: string[]): NextOptions | null {
  const lists = new Map<string, number[]>();
  let parallel = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--parallel" && !parallel) {
      parallel = true;
      continue;
    }
    // --only の空は、どれも選ばないことになり意味が無いので、誤りにする
    const list = numbers(args[i + 1], arg !== "--only");
    if (arg === undefined || !["--assigned", "--running", "--only"].includes(arg) || lists.has(arg) || !list)
      return null;
    lists.set(arg, list);
    i++;
  }
  return {
    limit: parallel ? PARALLEL_LIMIT : SEQUENTIAL_LIMIT,
    assigned: lists.get("--assigned") ?? [],
    running: lists.get("--running") ?? [],
    only: lists.get("--only") ?? null,
  };
}
