// 電話番号の登録・変更（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）。確認コードでは確かめない
import { Hono } from "hono";
import { normalizeField } from "../../domain/fields.ts";
import { onboarded, phoneOf } from "../../domain/member.ts";
import { normalizePhone } from "../../domain/phone.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { phoneForm, phoneTakenError, readForm } from "../../http/forms.ts";
import { applyPhone, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import { checkFields, errorOn, type FieldError, FIELDS } from "../../http/fields.ts";
import { phoneChangeBody } from "./views.ts";

export const phoneChange = new Hono<AppEnv>();

const PURPOSE = "電話番号の登録・変更";

const phoneChangeEntry = (c: C, s: Session, errors: FieldError[] = [], phone?: string) =>
  render(c, PURPOSE, phoneChangeBody({ current: phoneOf(s.user), errors, phone }), {
    status: errors.length ? 400 : 200,
    form: true,
  });

phoneChange.get("/phone/change", async (c) => {
  // 番号の無い会員はマイページを開けずここに来るので、ログアウトできるよう、開くだけなら本人確認を求めない（送るときに求める）
  const current = await getSession(c);
  if (current && !onboarded(current.user)) return phoneChangeEntry(c, current);
  const s = await requireFresh(c, "/phone/change", PURPOSE);
  if (s instanceof Response) return s;
  return phoneChangeEntry(c, s);
});

phoneChange.post("/phone/change", async (c) => {
  const s = await requireFresh(c, "/phone/change", PURPOSE);
  if (s instanceof Response) return s;
  const { phone: input } = await readForm(c, phoneForm);
  // 入力し直しやすいよう、受け付けない番号もハイフンなどを取り除いた形で欄に戻す
  const shown = normalizeField("phone", input);
  const invalid = checkFields([FIELDS.phone], { phone: input });
  const phone = normalizePhone(input);
  if (invalid.length || !phone) return phoneChangeEntry(c, s, invalid, shown);
  if (phoneOf(s.user) === phone) return phoneChangeEntry(c, s, errorOn("phone", "今と同じ電話番号です。"), shown);
  const limited = await takenCheckLimit(c);
  if (limited) return phoneChangeEntry(c, s, errorOn("phone", limited), shown);
  if ((await applyPhone(c, s.user, phone)) === "taken")
    return phoneChangeEntry(c, s, phoneTakenError(c.env.config), shown);
  return c.redirect("/mypage?done=phone");
});
