// ほかの会員のものかを知らせる確認の回数制限（docs/rules.md「確認コードの再送」の上限）。
// 知らせると、その電話番号が会員のものだと分かるので、同じ IP アドレスから確かめられる回数を抑える。
// 外部（回数の記録）は引数で受け取る。画面からの呼び出しは src/http/member.ts
import type { Limit, Verdict } from "../domain/throttle.ts";
import { resumeTime } from "../domain/ua.ts";

const TAKEN_CHECK_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };

/** 回数の記録（src/infra/db/throttle.ts） */
type ThrottleStore = {
  take(checks: readonly { key: string; limit: Limit }[]): Promise<Verdict>;
};

/** 確かめてよければ 1 回分を記録して null を返す。上限に達していれば、画面に出す文を返す */
export async function limitTakenCheck(store: ThrottleStore, ip: string): Promise<string | null> {
  const v = await store.take([{ key: `taken:ip:${ip}`, limit: TAKEN_CHECK_IP_LIMIT }]);
  return v.ok ? null : `確認の回数の上限に達しました。${resumeTime(v.retryAfterSec)}以降にお試しください。`;
}
