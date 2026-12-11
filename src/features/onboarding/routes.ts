// 会員登録（お名前・メールアドレス・電話番号）
import { Hono } from "hono";
import { z } from "zod";
import { isEmail, maskEmail } from "../../domain/email.ts";
import { canUseEmailLogin, cleanName, isNewAccount, missing, onboarded, phoneOf } from "../../domain/member.ts";
import { formatPhone, maskPhone, normalizePhone } from "../../domain/phone.ts";
import { apiError, otpError, redirectWithCookies, smsOtpError } from "../../http/auth-response.ts";
import { clearCookie, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { code, emailForm, field, nameForm, PHONE_INVALID, phoneForm, readForm } from "../../http/forms.ts";
import { applyPhone } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { emailWait, phoneWait, sendChangeCode, sendSmsCode } from "../../http/send-code.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import type { NameValues } from "../../http/views/layout.ts";
import { resendNotice, sendError, type SendResult } from "../../usecases/send-code.ts";
import { registerBody, registerVerifyBody, type RegisterView } from "./views.ts";

export const onboarding = new Hono<AppEnv>();

const formatPhoneOrNull = (phone: string | null) => (phone ? formatPhone(phone) : null);

// LINE・Google・メールアドレスのどれで登録しても、ログインのあとにこの2画面で必須の情報をそろえる。
//   /onboarding        足りない項目だけを1画面で入力する（Google のお名前は下書きとして入れる）
//   /onboarding/verify メールと SMS に届いたコードを1画面でまとめて入力する
// そろうまではマイページなどを開けない（src/app.ts の NEEDS_ONBOARDING）。すでにいる会員も、足りない項目だけ求める。

/** 確認待ちのメールアドレス・電話番号（入力画面から確認画面へ渡す） */
const ONBOARD_COOKIE = "onboard";
const pendingSchema = z.object({
  uid: z.string(),
  email: z.string().optional(),
  phone: z.string().optional(),
  phoneTaken: z.boolean().optional(),
  emailAt: z.number().optional(),
  phoneAt: z.number().optional(),
});
type Pending = z.infer<typeof pendingSchema>;

/** 入力を直して送り直したとき、送り先が同じで、前のコードがまだ使えるなら送り直さない（有効期限5分のうち4分まで） */
const REUSE_CODE_MS = 4 * 60_000;
/** まだ使えるコードを送った時刻。使えなければ undefined */
const reusableAt = (at: number | undefined) => (at !== undefined && Date.now() - at < REUSE_CODE_MS ? at : undefined);

async function readPending(c: C, uid: string): Promise<Pending | null> {
  const raw = await c.var.cookies.get(c, ONBOARD_COOKIE);
  if (raw === null) return null;
  try {
    const p = pendingSchema.safeParse(JSON.parse(raw));
    return p.success && p.data.uid === uid ? p.data : null;
  } catch {
    return null;
  }
}

/** Google の ID トークンのお名前。文字列かどうかは cleanName が確かめるので、ここでは値を問わない（無くてもよい） */
const idTokenNames = z.object({ family_name: z.unknown().optional(), given_name: z.unknown().optional() });

/** Google の ID トークン（ログイン時に保存したもの）から、お名前の下書きを取り出す */
async function googleNameHint(c: C, userId: string): Promise<NameValues | null> {
  const idToken = await c.var.store.users.googleIdToken(userId);
  const payload = idToken?.split(".")[1];
  if (!payload) return null;
  try {
    const json = idTokenNames.parse(
      JSON.parse(
        new TextDecoder().decode(
          Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0)),
        ),
      ),
    );
    const familyName = cleanName(json.family_name);
    const givenName = cleanName(json.given_name);
    return familyName && givenName ? { familyName, givenName } : null;
  } catch {
    return null;
  }
}

async function registerPage(c: C, s: Session, values: RegisterView["values"] = {}, errors: string[] = []) {
  const m = missing(c.env.config, s.user);
  let prefilled = false;
  if (m.name && !values.familyName && !values.givenName) {
    const hint = await googleNameHint(c, s.user.id);
    if (hint) {
      Object.assign(values, hint);
      prefilled = true;
    }
  }
  return render(
    c,
    "会員情報の登録",
    registerBody({
      needName: m.name,
      needEmail: m.email,
      needPhone: m.phone,
      values,
      verifiedEmail: canUseEmailLogin(c.env.config, s.user) ? s.user.email : null,
      verifiedPhone: formatPhoneOrNull(phoneOf(s.user)),
      prefilled,
      errors,
      canCancel: isNewAccount(s.user),
    }),
    { status: errors.length ? 400 : 200 },
  );
}

async function verifyPage(c: C, s: Session, pending: Pending, errors: string[] = [], notice: string | null = null) {
  const m = missing(c.env.config, s.user);
  const email = m.email && pending.email ? pending.email : null;
  const phone = m.phone && pending.phone ? pending.phone : null;
  return render(
    c,
    "確認コードの入力",
    registerVerifyBody({
      email: email ? maskEmail(email) : null,
      phone: phone ? maskPhone(phone) : null,
      emailWait: email ? await emailWait(c, email) : 0,
      phoneWait: phone ? await phoneWait(c, phone) : 0,
      phoneTaken: m.phone && pending.phoneTaken,
      errors,
      notice,
      canCancel: isNewAccount(s.user),
    }),
    { status: errors.length ? 400 : 200, resend: true },
  );
}

onboarding.get("/onboarding", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  if (onboarded(c.env.config, s.user)) return c.redirect("/mypage");
  const pending = await readPending(c, s.user.id);
  return registerPage(c, s, { email: pending?.email, phone: pending?.phone ? formatPhone(pending.phone) : undefined });
});

onboarding.post("/onboarding", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const m = missing(c.env.config, s.user);
  const values = await readForm(c, nameForm.extend(emailForm.shape).extend(phoneForm.shape));
  // 入力の誤りは、まとめて1回で知らせる
  const errors: string[] = [];
  const familyName = cleanName(values.familyName);
  const givenName = cleanName(values.givenName);
  if (m.name && (!familyName || !givenName)) errors.push("姓と名を、それぞれ30文字以内で入力してください。");
  if (m.email) {
    if (!isEmail(values.email)) errors.push("メールアドレスの形式を確かめてください。");
    else {
      // ほかの会員が使っているアドレスには確認コードが送られないため、ここで知らせる
      if (await c.var.store.users.emailTaken(values.email, s.user.id)) {
        errors.push(
          isNewAccount(s.user)
            ? "このメールアドレスは、すでに会員登録されています。以前に登録した方は「登録をやめる」を押してから、そのメールアドレスでログインしてください。"
            : "このメールアドレスは、すでに別の会員情報で使われています。",
        );
      }
    }
  }
  const phone = m.phone ? normalizePhone(values.phone) : null;
  if (m.phone && !phone) errors.push(PHONE_INVALID);
  if (errors.length) return registerPage(c, s, values, errors);

  // お名前は確認コードがいらないので、先に保存する
  if (m.name && familyName && givenName) await c.var.store.users.saveName(s.user.id, familyName, givenName);

  // 確認コードを送る（メールアドレスの登録は Better Auth のメールアドレス変更の仕組みを使う）。
  // 「入力した内容を直す」から戻ってきて送り先が変わっていなければ、届いているコードをそのまま使う
  const prev = await readPending(c, s.user.id);
  const pending: Pending = { uid: s.user.id };
  if (m.email) {
    const reuse = prev?.email === values.email ? reusableAt(prev.emailAt) : undefined;
    if (reuse !== undefined) pending.emailAt = reuse;
    else {
      const error = sendError(await sendChangeCode(c, values.email));
      if (error) return registerPage(c, s, values, [error]);
      pending.emailAt = Date.now();
    }
    pending.email = values.email;
  }
  if (m.phone && phone) {
    const reuse = prev?.phone === phone ? reusableAt(prev.phoneAt) : undefined;
    if (reuse !== undefined) pending.phoneAt = reuse;
    else {
      const error = sendError(await sendSmsCode(c, phone));
      if (error) return registerPage(c, s, values, [error]);
      pending.phoneAt = Date.now();
    }
    pending.phone = phone;
    pending.phoneTaken = Boolean(await c.var.store.users.otherPhoneOwner(phone, s.user.id));
  }
  if (!pending.email && !pending.phone) return c.redirect("/mypage?done=registered");
  await setCodeCookie(c, ONBOARD_COOKIE, JSON.stringify(pending));
  return c.redirect("/onboarding/verify");
});

onboarding.get("/onboarding/verify", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  return verifyPage(c, s, pending);
});

onboarding.post("/onboarding/resend", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  const { target } = await readForm(c, z.object({ target: field }));
  let r: SendResult | null = null;
  if (target === "email" && pending.email) r = await sendChangeCode(c, pending.email);
  if (target === "phone" && pending.phone) r = await sendSmsCode(c, pending.phone);
  if (!r) return c.redirect("/onboarding/verify");
  if (r.kind === "sent") {
    // 送った時刻を残す（入力を直したときに、このコードを使い続けるため）
    if (target === "email") pending.emailAt = Date.now();
    else pending.phoneAt = Date.now();
    await setCodeCookie(c, ONBOARD_COOKIE, JSON.stringify(pending));
  }
  const error = sendError(r);
  return verifyPage(c, s, pending, error ? [error] : [], resendNotice(r));
});

onboarding.post("/onboarding/verify", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  const m = missing(c.env.config, s.user);
  const form = await readForm(c, z.object({ smsOtp: code, emailOtp: code }));
  const errors: string[] = [];
  const confirmed: string[] = [];

  // 電話番号: コードを確かめ、ほかの会員に登録されていれば付け替える
  if (m.phone && pending.phone) {
    const otp = form.smsOtp;
    if (!/^\d{6}$/.test(otp)) errors.push("SMS のコード（6桁の数字）を入力してください。");
    else {
      const res = await c
        .get("auth")
        .api.consumePhoneNumberOTP({ body: { phoneNumber: pending.phone, code: otp }, asResponse: true });
      if (res.ok) {
        await applyPhone(c, s.user, pending.phone);
        confirmed.push("電話番号");
      } else errors.push(`SMS のコード：${smsOtpError((await apiError(res)).code)}`);
    }
  }
  // メールアドレス: コードを確かめて登録する
  if (m.email && pending.email) {
    const otp = form.emailOtp;
    if (!/^\d{6}$/.test(otp)) errors.push("メールのコード（6桁の数字）を入力してください。");
    else {
      const res = await c.get("auth").api.changeEmailEmailOTP({
        body: { newEmail: pending.email, otp },
        headers: c.req.raw.headers,
        asResponse: true,
      });
      if (res.ok) {
        for (const cookie of res.headers.getSetCookie()) c.header("set-cookie", cookie, { append: true });
        confirmed.push("メールアドレス");
      } else {
        const err = await apiError(res);
        errors.push(
          err.message === "Email already in use"
            ? "このメールアドレスは、すでに別の会員情報で使われています。"
            : `メールのコード：${otpError(err.code)}`,
        );
      }
    }
  }
  if (errors.length) {
    // 確認できたほうは登録済みになるので、残りだけを入力し直してもらう
    c.set("session", undefined);
    const fresh = (await getSession(c)) ?? s;
    return verifyPage(c, fresh, pending, errors, confirmed.length ? `${confirmed.join("と")}を確認しました。` : null);
  }
  clearCookie(c, ONBOARD_COOKIE);
  return c.redirect("/mypage?done=registered");
});

// 登録をやめる（間違えて別の方法で登録した場合など）。作ったばかりで、登録が済んでいない会員情報だけ削除する
onboarding.post("/onboarding/cancel", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員登録の取り消し");
  if (s instanceof Response) return s;
  if (onboarded(c.env.config, s.user) || !isNewAccount(s.user)) return c.redirect("/onboarding");
  const res = await c.get("auth").api.deleteUser({ body: {}, headers: c.req.raw.headers, asResponse: true });
  if (!res.ok) {
    console.error("登録の取り消しに失敗しました", res.status, await res.text());
    return c.redirect("/onboarding");
  }
  clearCookie(c, ONBOARD_COOKIE);
  return redirectWithCookies(c, "/?done=cancelled", res.headers);
});
