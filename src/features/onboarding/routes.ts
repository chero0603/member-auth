// 会員登録（お名前・メールアドレス・電話番号）
import { Hono } from "hono";
import { z } from "zod";
import { isEmail, maskEmail } from "../../domain/email.ts";
import { cleanKana, kanaError } from "../../domain/kana.ts";
import { canUseEmailLogin, cleanName, isNewAccount, missing, onboarded, phoneOf } from "../../domain/member.ts";
import { normalizePhone } from "../../domain/phone.ts";
import { apiError, otpError, redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import {
  code,
  emailForm,
  kanaForm,
  nameForm,
  PHONE_INVALID,
  PHONE_TAKEN,
  phoneForm,
  readForm,
} from "../../http/forms.ts";
import { applyPhone, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { emailWait, sendChangeCode } from "../../http/send-code.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import type { NameValues } from "../../http/views/layout.ts";
import { resendNotice, sendError, type SendResult } from "../../usecases/send-code.ts";
import { registerBody, registerVerifyBody, type RegisterView } from "./views.ts";

export const onboarding = new Hono<AppEnv>();

// LINE・Google・メールアドレスのどれで登録しても、ログインのあとにこの2画面で必須の情報をそろえる。
//   /onboarding        足りない項目だけを1画面で入力する（Google のお名前は下書きとして入れる）。お名前はここで保存する
//   /onboarding/verify メールアドレスを登録するときだけ、メールに届いたコードを入力する
// 電話番号は、メールアドレスの確認が要らなければ /onboarding で、要るならコードを確かめた時点で保存する
// （途中でやめても、番号が登録の済んでいない会員情報に残り、ほかの会員情報で使えなくならないように）
// そろうまではマイページなどを開けない（src/app.ts の NEEDS_ONBOARDING）。すでにいる会員も、足りない項目だけ求める。

/** 確認待ちのメールアドレスと、そのあとに登録する電話番号（入力画面から確認画面へ渡す） */
const ONBOARD_COOKIE = "onboard";
const pendingSchema = z.object({
  uid: z.string(),
  email: z.string(),
  emailAt: z.number(),
  phone: z.string().optional(),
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
      needKana: m.kana,
      needEmail: m.email,
      needPhone: m.phone,
      values,
      verifiedEmail: canUseEmailLogin(c.env.config, s.user) ? s.user.email : null,
      registeredPhone: phoneOf(s.user),
      prefilled,
      errors,
      canCancel: isNewAccount(s.user),
    }),
    { status: errors.length ? 400 : 200 },
  );
}

async function verifyPage(c: C, s: Session, pending: Pending, errors: string[] = [], notice: string | null = null) {
  return render(
    c,
    "確認コードの入力",
    registerVerifyBody({
      email: maskEmail(pending.email),
      emailWait: await emailWait(c, pending.email),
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
  return registerPage(c, s, { email: pending?.email, phone: pending?.phone });
});

const registerForm = nameForm.extend(kanaForm.shape).extend(emailForm.shape).extend(phoneForm.shape);
type Missing = ReturnType<typeof missing>;

type RegisterValues = z.infer<typeof registerForm>;

/** お名前とその読み（セイ・メイ）の誤り */
function nameErrors(m: Missing, values: RegisterValues): string[] {
  const errors: string[] = [];
  if (m.name && (!cleanName(values.familyName) || !cleanName(values.givenName))) {
    errors.push("姓と名を、それぞれ30文字以内で入力してください。");
  }
  if (m.kana) {
    for (const error of [kanaError("セイ", values.familyNameKana), kanaError("メイ", values.givenNameKana)]) {
      if (error) errors.push(error);
    }
  }
  return errors;
}

/** メールアドレスの誤り。ほかの会員が使っているアドレスには確認コードが送られないため、ここで知らせる */
async function emailError(c: C, s: Session, email: string): Promise<string | null> {
  if (!isEmail(email)) return "メールアドレスの形式を確かめてください。";
  if (!(await c.var.store.users.emailTaken(email, s.user.id))) return null;
  return isNewAccount(s.user)
    ? "このメールアドレスは、すでに会員登録されています。以前に登録した方は「登録をやめる」を押してから、そのメールアドレスでログインしてください。"
    : "このメールアドレスは、すでに別の会員情報で使われています。";
}

/** 電話番号の誤り（形、ほかの会員が登録しているか。確かめる回数には上限がある） */
async function phoneError(c: C, s: Session, phone: string | null): Promise<string | null> {
  if (!phone) return PHONE_INVALID;
  const limited = await takenCheckLimit(c);
  if (limited) return limited;
  return (await c.var.store.users.phoneTaken(phone, s.user.id)) ? PHONE_TAKEN : null;
}

/** 入力の誤りを、まとめて1回で知らせるために集める */
async function registerErrors(
  c: C,
  s: Session,
  m: Missing,
  values: RegisterValues,
  phone: string | null,
): Promise<string[]> {
  const errors = nameErrors(m, values);
  const email = m.email ? await emailError(c, s, values.email) : null;
  if (email) errors.push(email);
  const phoneProblem = m.phone ? await phoneError(c, s, phone) : null;
  if (phoneProblem) errors.push(phoneProblem);
  return errors;
}

/** まだ使えるコードがあれば、それを送った時刻を返す。なければ送って今の時刻を返す。送れなければ画面に出す文 */
async function sendOrReuse(prevAt: number | undefined, send: () => Promise<SendResult>): Promise<number | string> {
  const reuse = reusableAt(prevAt);
  if (reuse !== undefined) return reuse;
  return sendError(await send()) ?? Date.now();
}

/**
 * メールアドレスの登録のコードを送り、確認待ちの内容を返す（Better Auth のメールアドレス変更の仕組みを使う）。
 * 「入力した内容を直す」から戻ってきて送り先が変わっていなければ、届いているコードをそのまま使う。
 * 送れなかったときは画面に出す文を返す
 */
async function sendRegisterCode(c: C, s: Session, email: string, phone: string | null): Promise<Pending | string> {
  const prev = await readPending(c, s.user.id);
  const at = await sendOrReuse(prev?.email === email ? prev.emailAt : undefined, () =>
    sendChangeCode(c, email, "entered"),
  );
  if (typeof at === "string") return at;
  return { uid: s.user.id, email, emailAt: at, ...(phone ? { phone } : {}) };
}

onboarding.post("/onboarding", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const m = missing(c.env.config, s.user);
  const values = await readForm(c, registerForm);
  const phone = m.phone ? normalizePhone(values.phone) : null;
  const errors = await registerErrors(c, s, m, values, phone);
  if (errors.length) return registerPage(c, s, values, errors);

  // お名前は確認コードがいらないので、先に保存する
  const familyName = cleanName(values.familyName);
  const givenName = cleanName(values.givenName);
  if (m.name && familyName && givenName) await c.var.store.users.saveName(s.user.id, familyName, givenName);
  const familyNameKana = cleanKana(values.familyNameKana);
  const givenNameKana = cleanKana(values.givenNameKana);
  if (m.kana && familyNameKana && givenNameKana) {
    await c.var.store.users.saveKana(s.user.id, familyNameKana, givenNameKana);
  }

  if (!m.email) {
    // 確かめたあとに、ほかの会員が同じ番号を登録したときは、登録せずに知らせる
    if (m.phone && phone && (await applyPhone(c, s.user, phone)) === "taken") {
      return registerPage(c, s, values, [PHONE_TAKEN]);
    }
    return c.redirect("/mypage?done=registered");
  }
  const pending = await sendRegisterCode(c, s, values.email, phone);
  if (typeof pending === "string") return registerPage(c, s, values, [pending]);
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
  const r = await sendChangeCode(c, pending.email, "known");
  if (r.kind === "sent") {
    // 送った時刻を残す（入力を直したときに、このコードを使い続けるため）
    pending.emailAt = Date.now();
    await setCodeCookie(c, ONBOARD_COOKIE, JSON.stringify(pending));
  }
  const error = sendError(r);
  return verifyPage(c, s, pending, error ? [error] : [], resendNotice(r));
});

/** メールのコードを確かめ、メールアドレスを登録する。誤りなら画面に出す文 */
async function confirmEmail(c: C, email: string, otp: string): Promise<string | null> {
  if (!/^\d{6}$/.test(otp)) return "メールのコード（6桁の数字）を入力してください。";
  const res = await c.get("auth").api.changeEmailEmailOTP({
    body: { newEmail: email, otp },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  if (res.ok) {
    for (const cookie of res.headers.getSetCookie()) c.header("set-cookie", cookie, { append: true });
    return null;
  }
  const err = await apiError(res);
  return err.message === "Email already in use"
    ? "このメールアドレスは、すでに別の会員情報で使われています。"
    : `メールのコード：${otpError(err.code)}`;
}

onboarding.post("/onboarding/verify", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  const m = missing(c.env.config, s.user);
  if (!m.email) {
    clearCookie(c, ONBOARD_COOKIE);
    return c.redirect("/mypage?done=registered");
  }
  const phone = m.phone ? pending.phone : undefined;
  // 入力のあとに、ほかの会員が同じ番号を登録したときは、コードを使う前に知らせる（「入力した内容を直す」で直してもらう）
  if (phone && (await c.var.store.users.phoneTaken(phone, s.user.id))) return verifyPage(c, s, pending, [PHONE_TAKEN]);
  const form = await readForm(c, z.object({ emailOtp: code }));
  const error = await confirmEmail(c, pending.email, form.emailOtp);
  if (error) return verifyPage(c, s, pending, [error]);
  clearCookie(c, ONBOARD_COOKIE);
  // 確かめたあとに、ほかの会員が同じ番号を登録したときは、入力の画面で別の番号を入力してもらう
  if (phone && (await applyPhone(c, s.user, phone)) === "taken") return c.redirect("/onboarding");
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
