// 電話番号の登録・変更（README「ほかの会員が登録している電話番号は受け付けない」）。確認コードでは確かめない
import { Hono } from "hono";
import { phoneOf } from "../../domain/member.ts";
import { normalizePhone } from "../../domain/phone.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { PHONE_INVALID, PHONE_TAKEN, phoneForm, readForm } from "../../http/forms.ts";
import { applyPhone, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { phoneChangeBody } from "./views.ts";

export const phoneChange = new Hono<AppEnv>();

const PURPOSE = "電話番号の登録・変更";

const phoneChangeEntry = (c: C, s: Session, error?: string | null, phone?: string) =>
  render(c, PURPOSE, phoneChangeBody({ current: phoneOf(s.user), error, phone }), { status: error ? 400 : 200 });

phoneChange.get("/phone/change", async (c) => {
  const s = await requireFresh(c, "/phone/change", PURPOSE);
  if (s instanceof Response) return s;
  return phoneChangeEntry(c, s);
});

phoneChange.post("/phone/change", async (c) => {
  const s = await requireFresh(c, "/phone/change", PURPOSE);
  if (s instanceof Response) return s;
  const { phone: input } = await readForm(c, phoneForm);
  const phone = normalizePhone(input);
  if (!phone) return phoneChangeEntry(c, s, PHONE_INVALID, input);
  if (phoneOf(s.user) === phone) return phoneChangeEntry(c, s, "今と同じ電話番号です。", input);
  const limited = await takenCheckLimit(c);
  if (limited) return phoneChangeEntry(c, s, limited, input);
  if ((await applyPhone(c, s.user, phone)) === "taken") return phoneChangeEntry(c, s, PHONE_TAKEN, input);
  return c.redirect("/mypage?done=phone");
});
