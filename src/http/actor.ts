// 操作の記録に残す、操作した人（src/domain/audit.ts）。端末名は User-Agent から作り、User-Agent そのものは残さない
import type { Actor, ActorType } from "../domain/audit.ts";
import { deviceLabel } from "../domain/ua.ts";
import type { C } from "./context.ts";

export const actorOf = (c: C, type: ActorType, id: string): Actor => ({
  type,
  id,
  device: deviceLabel(c.req.header("user-agent")),
});
