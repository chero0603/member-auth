// 電話番号の無い会員（運営が外した会員）の、電話番号の登録（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」）。
// 確認コードでは確かめない。番号のある会員の変更は、マイページの「編集」（src/features/mypage）で行う
import { Hono, type MiddlewareHandler } from "hono";
import { normalizeField } from "../../domain/fields.ts";
import { onboarded } from "../../domain/member.ts";
import { normalizePhone } from "../../domain/phone.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { phoneForm, phoneTakenError, readForm } from "../../http/forms.ts";
import { applyPhone, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import { checkFields, errorOn, type FieldError, FIELDS } from "../../http/fields.ts";
import { phoneChangeBody } from "./views.ts";

export const phoneChange = new Hono<AppEnv>();

const PURPOSE = "電話番号の登録";

const phoneChangeEntry = (c: C, errors: FieldError[] = [], phone?: string) =>
  render(c, PURPOSE, phoneChangeBody({ errors, phone }), { status: errors.length ? 400 : 200, form: true });

/** 番号の無い会員だけを通す */
const withoutPhone: MiddlewareHandler<AppEnv> = async (c, next) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  if (onboarded(s.user)) return c.redirect("/mypage");
  return next();
};

// マイページを開けずここに来るので、ログアウトできるよう、開くだけなら本人確認を求めない（送るときに求める）
phoneChange.get("/phone/change", withoutPhone, (c) => phoneChangeEntry(c));

phoneChange.post("/phone/change", withoutPhone, async (c) => {
  const s = await requireFresh(c, "/phone/change", PURPOSE);
  if (s instanceof Response) return s;
  const { phone: input } = await readForm(c, phoneForm);
  // 入力し直しやすいよう、受け付けない番号もハイフンなどを取り除いた形で欄に戻す
  const shown = normalizeField("phone", input);
  const invalid = checkFields([FIELDS.phone], { phone: input });
  const phone = normalizePhone(input);
  if (invalid.length || !phone) return phoneChangeEntry(c, invalid, shown);
  const limited = await takenCheckLimit(c);
  if (limited) return phoneChangeEntry(c, errorOn("phone", limited), shown);
  const result = await applyPhone(c, s.user, phone);
  if (result === "taken") return phoneChangeEntry(c, phoneTakenError(c.env.config), shown);
  return c.redirect(result === "saved" ? "/mypage?done=phone" : "/mypage");
});
