// サービス管理者の画面: 会員の検索と、お問い合わせを受けての連絡先の修正（メールアドレスの書き換え・電話番号の解除）。
// 連絡先は、どの画面でも伏せて出す（本人の確かめは、伺った連絡先で完全一致の検索をして行う）
import { Hono } from "hono";
import { z } from "zod";
import { maskEmail } from "../../domain/email.ts";
import { supportChangedMail } from "../../domain/mail.ts";
import { maskPhone, normalizePhone } from "../../domain/phone.ts";
import { formatJst } from "../../domain/ua.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkFields, errorOn, type FieldError, FIELDS } from "../../http/fields.ts";
import { emailForm, readForm, reasonForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { requireAdmin } from "./session.ts";
import { memberBody, membersBody } from "./views.ts";

export const members = new Hono<AppEnv>();

const MEMBERS = "/admin/members";
const DONE_NOTICES = new Map(
  Object.entries({
    email: "メールアドレスを書き換え、ログイン中の端末をすべてログアウトしました。前と新しいアドレスに知らせました。",
    phone: "電話番号を外し、確認済みのアドレスに知らせました。",
    failed: "操作できませんでした。今の状態を確かめて、もう一度お試しください。",
  }),
);
const TAKEN = "このメールアドレスは、ほかの会員が使っています。別のメールアドレスを入力してください。";
const phoneReasonForm = z.object({ phoneReason: reasonForm.shape.reason });
/** どの画面・操作も、10 分以内のパスキーでの確認を求める（会員の連絡先を扱うため） */
const guard = (c: C, next = MEMBERS) => requireAdmin(c, { fresh: true, next });
const nameOf = (m: { familyName: string | null; givenName: string | null }) =>
  [m.familyName, m.givenName].filter(Boolean).join(" ") || "（お名前なし）";
const maskedPhone = (phone: string | null) => (phone ? maskPhone(phone) : "電話番号なし");
const notFound = (c: C) => c.text("会員が見つかりません。", 404);

members.get(MEMBERS, async (c) => {
  const s = await guard(c);
  if (s instanceof Response) return s;
  const query = (c.req.query("q") ?? "").trim().slice(0, 254);
  const found = query ? await c.var.store.members.search(query, normalizePhone(query)) : null;
  const list = found?.map((m) => ({
    id: m.id,
    name: nameOf(m),
    email: maskEmail(m.email),
    phone: maskedPhone(m.phoneNumber),
  }));
  return render(c, "会員", membersBody({ query, members: list ?? null }));
});

const memberPage = async (
  c: C,
  id: string,
  form: { errors?: FieldError[]; email?: string; reason?: string; phoneReason?: string } = {},
) => {
  const m = await c.var.store.members.find(id);
  if (!m) return notFound(c);
  const done = c.req.query("done") ?? "";
  const errors = form.errors ?? [];
  const body = memberBody({
    member: {
      id: m.id,
      name: nameOf(m),
      email: maskEmail(m.email),
      emailVerified: m.emailVerified,
      phone: m.phoneNumber && maskPhone(m.phoneNumber),
      createdAt: formatJst(m.createdAt),
    },
    notice: DONE_NOTICES.get(done) ?? null,
    failed: done === "failed",
    errors,
    email: form.email ?? "",
    reason: form.reason ?? "",
    phoneReason: form.phoneReason ?? "",
  });
  return render(c, nameOf(m), body, { form: true, status: errors.length ? 400 : 200 });
};

members.get(`${MEMBERS}/:id`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${MEMBERS}/${id}`);
  return s instanceof Response ? s : memberPage(c, id);
});

members.post(`${MEMBERS}/:id/email`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${MEMBERS}/${id}`);
  if (s instanceof Response) return s;
  const [{ email }, { reason }] = [await readForm(c, emailForm), await readForm(c, reasonForm)];
  const invalid = checkFields([FIELDS.email, FIELDS.reason], { email, reason });
  if (invalid.length) return memberPage(c, id, { errors: invalid, email, reason });
  if (!z.email().safeParse(email).success)
    return memberPage(c, id, {
      errors: errorOn("email", "このメールアドレスは使えません。別のメールアドレスを入力してください。"),
      email,
      reason,
    });
  if (await c.var.store.users.emailTaken(email, id))
    return memberPage(c, id, { errors: errorOn("email", TAKEN), email, reason });
  // 前のアドレスは、書き換える前に確認済みのものだけを控える（未確認や内部用のアドレスには送らない）
  const previous = await c.var.store.users.notificationEmail(id);
  if (!(await c.var.store.members.changeEmail(id, email, s.user.id, reason)))
    return c.redirect(`${MEMBERS}/${id}?done=failed`);
  const when = formatJst(new Date());
  for (const to of new Set([previous, email]))
    if (to) await c.var.queueMail(supportChangedMail(c.env.config, to, when, "email"));
  return c.redirect(`${MEMBERS}/${id}?done=email`);
});

members.post(`${MEMBERS}/:id/phone/remove`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${MEMBERS}/${id}`);
  if (s instanceof Response) return s;
  const { phoneReason } = await readForm(c, phoneReasonForm);
  const invalid = checkFields([{ ...FIELDS.reason, id: "phoneReason" }], { phoneReason });
  if (invalid.length) return memberPage(c, id, { errors: invalid, phoneReason });
  if (!(await c.var.store.members.removePhone(id, s.user.id, phoneReason)))
    return c.redirect(`${MEMBERS}/${id}?done=failed`);
  const to = await c.var.store.users.notificationEmail(id);
  if (to) await c.var.queueMail(supportChangedMail(c.env.config, to, formatJst(new Date()), "phone"));
  return c.redirect(`${MEMBERS}/${id}?done=phone`);
});
