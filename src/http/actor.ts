// 操作の記録に残す、操作した人（src/domain/audit.ts）。端末名は User-Agent から作り、User-Agent そのものは残さない
import type { Actor, ActorType, MemberAction } from "../domain/audit.ts";
import { deviceLabel } from "../domain/ua.ts";
import type { C } from "./context.ts";

export const actorOf = (c: C, type: ActorType, id: string): Actor => ({
  type,
  id,
  device: deviceLabel(c.req.header("user-agent")),
});

/**
 * 会員本人の操作のうち、画面の処理で行うもの（Better Auth を通らないか、画面からだけ呼ぶもの）を記録する。
 * ログインと Better Auth の API で行う操作は src/infra/member-audit.ts が記録する。記録できなくても例外は出さない
 */
export const recordMemberAction = (c: C, action: MemberAction, userId: string) =>
  c.var.store.auditLog.recordMember(action, userId, deviceLabel(c.req.header("user-agent")), c.var.emit);
