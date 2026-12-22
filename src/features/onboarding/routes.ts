// 会員登録（お名前・メールアドレス・電話番号）
import { Hono } from "hono";
import { z } from "zod";
import { maskEmail } from "../../domain/email.ts";
import { normalizeField } from "../../domain/fields.ts";
import { cleanKana } from "../../domain/kana.ts";
import { canUseEmailLogin, cleanName, missing, onboarded, phoneOf } from "../../domain/member.ts";
import { reusableAt } from "../../domain/signup.ts";
import { normalizePhone } from "../../domain/phone.ts";
import { checkCode, otpError } from "../../http/auth-response.ts";
import { clearCookie, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { code, emailForm, kanaForm, nameForm, phoneForm, phoneTakenError, readForm } from "../../http/forms.ts";
import { notifyRegistrationComplete, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { emailWait, sendChangeCode } from "../../http/send-code.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import {
  checkFields,
  codeField,
  errorOn,
  type FieldError,
  type FieldSpec,
  FIELDS,
  pageError,
} from "../../http/fields.ts";
import { type NameValues } from "../../http/views/fields.ts";
import { resendNotice, sendError, type SendResult } from "../../usecases/send-code.ts";
import { registerPhone } from "../../usecases/register-phone.ts";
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

async function registerPage(c: C, s: Session, values: RegisterView["values"] = {}, errors: FieldError[] = []) {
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
    }),
    { status: errors.length ? 400 : 200, form: true },
  );
}

type VerifyState = { errors?: FieldError[]; notice?: string | null; emailOtp?: string };

async function verifyPage(c: C, pending: Pending, state: VerifyState = {}) {
  return render(
    c,
    "確認コードの入力",
    registerVerifyBody({
      email: maskEmail(pending.email),
      emailWait: await emailWait(c, pending.email),
      ...state,
    }),
    { status: state.errors?.length ? 400 : 200, resend: true, form: true },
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

/** 足りない項目の欄（その欄の形の誤りを確かめる） */
const neededFields = (m: Missing): FieldSpec[] => [
  ...(m.name ? [FIELDS.familyName, FIELDS.givenName] : []),
  ...(m.kana ? [FIELDS.familyNameKana, FIELDS.givenNameKana] : []),
  ...(m.email ? [FIELDS.email] : []),
  ...(m.phone ? [FIELDS.phone] : []),
];

/** ほかの会員が使っているメールアドレスか。確認コードが送られないため、ここで知らせる */
const EMAIL_TAKEN = "このメールアドレスは、すでに別の会員情報で使われています。";

/**
 * 形の正しいメールアドレス・電話番号が、ほかの会員のものかを確かめる（確かめないものは null）。確かめる回数には上限があり
 * （知らせると、そのアドレスや番号が会員のものと分かるため）、メールアドレスと電話番号を合わせて 1 回と数える
 */
async function takenErrors(c: C, s: Session, email: string | null, phone: string | null): Promise<FieldError[]> {
  if (!email && !phone) return [];
  const limited = await takenCheckLimit(c);
  if (limited) return errorOn(email ? "email" : "phone", limited);
  const users = c.var.store.users;
  return [
    ...(email && (await users.emailTaken(email, s.user.id)) ? errorOn("email", EMAIL_TAKEN) : []),
    ...(phone && (await users.phoneTaken(phone, s.user.id)) ? phoneTakenError(c.env.config) : []),
  ];
}

/** 入力の誤りを、まとめて1回で知らせるために集める（欄の形を確かめ、形の正しい欄だけ、ほかの会員との重なりを確かめる） */
async function registerErrors(
  c: C,
  s: Session,
  m: Missing,
  values: RegisterValues,
  phone: string | null,
): Promise<FieldError[]> {
  const errors = checkFields(neededFields(m), values);
  const valid = (field: string) => !errors.some((e) => e.field === field);
  const email = m.email && valid("email") ? values.email : null;
  return [...errors, ...(await takenErrors(c, s, email, m.phone && valid("phone") ? phone : null))];
}

/** 誤りがあったときに欄へ戻す値（入力し直しやすいよう、整形した形にする） */
const shownValues = (values: RegisterValues): RegisterView["values"] => ({
  familyName: normalizeField("name", values.familyName),
  givenName: normalizeField("name", values.givenName),
  familyNameKana: normalizeField("kana", values.familyNameKana),
  givenNameKana: normalizeField("kana", values.givenNameKana),
  email: values.email,
  phone: normalizeField("phone", values.phone),
});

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

async function postOnboarding(c: C, s: Session) {
  const m = missing(c.env.config, s.user);
  const values = await readForm(c, registerForm);
  const phone = m.phone ? normalizePhone(values.phone) : null;
  const errors = await registerErrors(c, s, m, values, phone);
  if (errors.length) return registerPage(c, s, shownValues(values), errors);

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
    if (m.phone && phone && (await registerPhone({ users: c.var.store.users }, s.user, phone)) === "taken") {
      return registerPage(c, s, shownValues(values), phoneTakenError(c.env.config));
    }
    notifyRegistrationComplete(c, s.user.email);
    return c.redirect("/mypage?done=registered");
  }
  const pending = await sendRegisterCode(c, s, values.email, phone);
  if (typeof pending === "string") return registerPage(c, s, shownValues(values), errorOn("email", pending));
  await setCodeCookie(c, ONBOARD_COOKIE, JSON.stringify(pending));
  return c.redirect("/onboarding/verify");
}

onboarding.post("/onboarding", async (c) => {
  const s = await requireFresh(c, "/onboarding", "会員情報の登録");
  if (s instanceof Response) return s;
  if (onboarded(c.env.config, s.user)) return c.redirect("/mypage");
  return postOnboarding(c, s);
});

onboarding.get("/onboarding/verify", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const pending = await readPending(c, s.user.id);
  if (!pending) return c.redirect("/onboarding");
  return verifyPage(c, pending);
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
  return verifyPage(c, pending, { errors: pageError(sendError(r)), notice: resendNotice(r) });
});

/** メールのコードを確かめ、メールアドレスを登録する。誤りなら画面に出す文 */
async function confirmEmail(c: C, email: string, otp: string): Promise<string | null> {
  const { res, err } = await checkCode(c, "member", () =>
    c.get("auth").api.changeEmailEmailOTP({
      body: { newEmail: email, otp },
      headers: c.req.raw.headers,
      asResponse: true,
    }),
  );
  if (res.ok) {
    for (const cookie of res.headers.getSetCookie()) c.header("set-cookie", cookie, { append: true });
    return null;
  }
  return err.message === "Email already in use"
    ? "このメールアドレスは、すでに別の会員情報で使われています。"
    : otpError(err.code);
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
  if (phone && (await c.var.store.users.phoneTaken(phone, s.user.id))) {
    return verifyPage(c, pending, { errors: phoneTakenError(c.env.config, null) });
  }
  const form = await readForm(c, z.object({ emailOtp: code }));
  const invalid = checkFields([codeField("emailOtp", "メールのコード")], form);
  if (invalid.length) return verifyPage(c, pending, { errors: invalid, emailOtp: form.emailOtp });
  const error = await confirmEmail(c, pending.email, form.emailOtp);
  if (error) return verifyPage(c, pending, { errors: errorOn("emailOtp", error), emailOtp: form.emailOtp });
  clearCookie(c, ONBOARD_COOKIE);
  // 確かめたあとに、ほかの会員が同じ番号を登録したときは、入力の画面で別の番号を入力してもらう
  if (phone && (await registerPhone({ users: c.var.store.users }, s.user, phone)) === "taken")
    return c.redirect("/onboarding");
  notifyRegistrationComplete(c, pending.email);
  return c.redirect("/mypage?done=registered");
});
