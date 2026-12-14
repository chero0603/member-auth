// 仕様の総当たりの確かめ（#186 の試行）。モデル（状態と、起こりうる出来事）の取りうる状態をすべてたどり、守るべき性質
// （不変条件）が破れる最短の手順を探す。状態は JSON にできる値だけで書く（同じ状態を 2 度たどらないために、JSON で比べる）

/** 出来事。next は起きた後の状態。今の状態では起きないなら null */
export type Event<S> = { name: string; next: (state: S) => S | null };

export type Explored = {
  /** 不変条件が破れる最短の手順（出来事の名前の並び）。破れなければ null */
  trace: string[] | null;
  /** たどった状態の数 */
  states: number;
  /** 取りうる状態をすべてたどったか。false なら、depth より長い手順は調べていない（破れて途中でやめたときも false） */
  exhausted: boolean;
};

/** initial から、出来事を depth 回まで起こした状態を、手順の短い順にすべて調べる */
export function explore<S>(initial: S, events: Event<S>[], holds: (state: S) => boolean, depth: number): Explored {
  const seen = new Set([JSON.stringify(initial)]);
  if (!holds(initial)) return { trace: [], states: seen.size, exhausted: false };
  let frontier = [{ state: initial, trace: new Array<string>() }];
  for (let i = 0; i < depth && frontier.length; i++) {
    const following: typeof frontier = [];
    for (const { state, trace } of frontier) {
      for (const event of events) {
        const next = event.next(state);
        if (next === null) continue;
        const key = JSON.stringify(next);
        if (seen.has(key)) continue;
        seen.add(key);
        const steps = [...trace, event.name];
        if (!holds(next)) return { trace: steps, states: seen.size, exhausted: false };
        following.push({ state: next, trace: steps });
      }
    }
    frontier = following;
  }
  return { trace: null, states: seen.size, exhausted: frontier.length === 0 };
}
