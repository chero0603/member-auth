// 新規登録。メールのコード・LINE・Google で本人を確かめたあと、ここで必須の情報を入力してもらい、そろって確かめられた時点で
// 会員とログイン状態をまとめて作る（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。途中でやめても会員は残らない。
//   /signup        お名前・セイ・メイ・電話番号。確かめたメールアドレスが無ければ（LINE など）メールアドレスも入力する
//   /signup/verify 入力したメールアドレスに届いたコードを入力する（メールアドレスを入力したときだけ）
// 登録の途中の情報と Cookie は src/http/signup.ts、会員を作るのは src/infra/signup-completion.ts
import { bodyLimit } from "hono/body-limit";
import { profileLimit, publicForm, publicName, tooBig, uploadIcon } from "../../http/public-profile.ts";
import { Hono } from "hono";
import { z } from "zod";
import { sha256 } from "../../domain/hash.ts";
import { maskEmail } from "../../domain/email.ts";
import { normalizeField } from "../../domain/fields.ts";
import { cleanKana } from "../../domain/kana.ts";
import { accountRegisteredMail } from "../../domain/mail.ts";
import { cleanName } from "../../domain/member.ts";
import { normalizePhone } from "../../domain/phone.ts";
import {
  reusableAt,
  SIGNUP_ACCOUNT_TAKEN,
  SIGNUP_EMAIL_TAKEN,
  SIGNUP_PHONE_TAKEN,
  SIGNUP_REQUIRED,
  type SignUpData,
  type SignUpEntered,
  signUpMarkExpiresAt,
} from "../../domain/signup.ts";
import { formatJst } from "../../domain/ua.ts";
import {
  apiError,
  authHeaders,
  checkCode,
  otpError,
  redirectWithCookies,
  sessionToken,
} from "../../http/auth-response.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { emailForm, kanaForm, nameForm, otpForm, phoneForm, phoneTakenError, readForm } from "../../http/forms.ts";
import { sendLater, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { emailWait, NOTICE_OTP_TYPE, sendLoginCode, sendSignUpTakenNotice } from "../../http/send-code.ts";
import { getSession } from "../../http/session.ts";
import { cancelSignUp, discardSignUp, readSignUp, saveSignUp } from "../../http/signup.ts";
import { checkFields, codeField, errorOn, type FieldError, FIELDS } from "../../http/fields.ts";
import type { CodeState } from "../../http/views/pages.ts";
import { importIcon } from "../../usecases/import-icon.ts";
import { resendNotice, sendError, type SendResult } from "../../usecases/send-code.ts";
import { signUpBody, type SignUpView, signUpVerifyBody } from "./views.ts";

export const signup = new Hono<AppEnv>();

const signUpForm = nameForm.extend(kanaForm.shape).extend(emailForm.shape).extend(phoneForm.shape);
type SignUpValues = z.infer<typeof signUpForm>;
/** 入力する欄。確かめたメールアドレスが無ければ、メールアドレスも */
const signUpFields = (needEmail: boolean) => [
  FIELDS.familyName,
  FIELDS.givenName,
  FIELDS.familyNameKana,
  FIELDS.givenNameKana,
  ...(needEmail ? [FIELDS.email] : []),
  FIELDS.phone,
];

type Active = { data: SignUpData; tokenHash: string; expiresAt: Date };
/** 登録の完了の応答（src/infra/signup-completion.ts） */
const completed = z.object({ userId: z.string() });
/** 会員にする値（確かめて整形したもの） */
type MemberFields = Omit<SignUpEntered, "email" | "sentAt" | "notified">;

/** 先に受け付けた登録があるので断る。ログイン中でも、ログイン画面の URL が案内を出す（src/features/login） */
const BUSY = "/?error=signup_busy";

/**
 * 登録の途中の情報。無ければログイン画面（期限が過ぎていれば案内つき）へ、ログイン中ならマイページへ回す。登録を完了する処理が
 * 先に受け付けていれば（済んだ後も）、送ったものは受け付けられないと伝える
 */
async function activeSignUp(c: C): Promise<Active | Response> {
  const s = await readSignUp(c);
  const refused = s.kind === "busy" || s.kind === "done";
  if (refused && c.req.method === "POST") return c.redirect(BUSY);
  if (await getSession(c)) return c.redirect("/mypage");
  if (s.kind === "active") {
    // 更新前に Google で始めた登録には、自社のコードを通していない email が残っている。
    const { email, ...rest } = s.data;
    if (email && rest.account?.providerId === "google" && !rest.codeVerified) {
      return { ...s, data: { ...rest, draftEmail: email } };
    }
    return s;
  }
  if (refused) return c.redirect(BUSY);
  return c.redirect(s.kind === "expired" ? "/?error=signup_expired" : "/");
}

/** 登録を始めた方法（お知らせのメールに書く） */
const providerLabel = (data: SignUpData) => (data.account?.providerId === "google" ? "Google" : "LINE");

const iconVersion = async (data: SignUpData) => (data.draftIcon ? sha256(data.draftIcon) : undefined);

async function signUpPage(
  c: C,
  data: SignUpData,
  values: SignUpView["values"],
  errors: FieldError[] = [],
  status: 400 | 429 | 503 = 400,
) {
  const prefilled = Boolean(data.draft && !data.entered && values.familyName === data.draft.familyName);
  return render(
    c,
    "会員情報の登録",
    signUpBody({
      username: data.username ?? "",
      iconVersion: await iconVersion(data),
      iconFrom: data.socialIcon || data.picture ? providerLabel(data) : null,
      verifiedEmail: data.email ?? null,
      values,
      prefilled,
      errors,
    }),
    {
      status: errors.length ? status : 200,
      icon: true,
      form: true,
    },
  );
}

/** 初めに欄へ入れる値。コードの画面から「入力した内容を直す」で戻ったときは前の入力、それ以外は Google のお名前とメールアドレスの下書き */
function initialValues(data: SignUpData): SignUpView["values"] {
  if (data.entered) return { ...data.entered, phone: data.entered.phoneNumber };
  return { ...data.draft, email: data.draftEmail };
}

/** 誤りがあったときに欄へ戻す値（入力し直しやすいよう、整形した形にする） */
const shownValues = (values: SignUpValues): SignUpView["values"] => ({
  familyName: normalizeField("name", values.familyName),
  givenName: normalizeField("name", values.givenName),
  familyNameKana: normalizeField("kana", values.familyNameKana),
  givenNameKana: normalizeField("kana", values.givenNameKana),
  email: values.email,
  phone: normalizeField("phone", values.phone),
});

/**
 * 入力の誤りを、まとめて1回で知らせるために集める。電話番号は、形が正しければほかの会員のものかを確かめる（回数に上限がある）。
 * メールアドレスがほかの会員のものかは、画面では知らせない（会員かどうかを分からないようにするため。お知らせのメールを送る）
 */
async function signUpErrors(c: C, values: SignUpValues, needEmail: boolean): Promise<FieldError[]> {
  const errors = checkFields(signUpFields(needEmail), values);
  const phone = normalizePhone(values.phone);
  if (phone && !errors.some((e) => e.field === "phone")) {
    const limited = await takenCheckLimit(c);
    if (limited) errors.push(...errorOn("phone", limited));
    else if (await c.var.store.users.phoneTaken(phone)) errors.push(...phoneTakenError(c.env.config));
  }
  return errors;
}

/** 確かめた入力を、会員にする形にする。どれかが受け付けない形なら null（signUpErrors が誤りを返すので、ここには来ない） */
function memberFields(values: SignUpValues): MemberFields | null {
  const familyName = cleanName(values.familyName);
  const givenName = cleanName(values.givenName);
  const familyNameKana = cleanKana(values.familyNameKana);
  const givenNameKana = cleanKana(values.givenNameKana);
  const phoneNumber = normalizePhone(values.phone);
  return familyName && givenName && familyNameKana && givenNameKana && phoneNumber
    ? { familyName, givenName, familyNameKana, givenNameKana, phoneNumber }
    : null;
}

/**
 * 会員・ログイン方法・ログイン状態を作る。ほかの会員と重なったときは、作らずに知らせる。作る前に途中の情報を受け取り、
 * 「登録をやめる」や期限切れ、ほかの画面からの完了が先なら作らない（先に受け付けた方だけを有効にする）
 */
async function complete(c: C, s: Active, email: string, fields: MemberFields) {
  const { signUps } = c.var.store;
  const taken = await signUps.claim(s.tokenHash, signUpMarkExpiresAt(new Date()));
  if (taken !== "done") return c.redirect(taken === "busy" ? BUSY : "/?error=signup_expired");
  /** 作れなかったときに、送り直せるよう途中の情報を戻す */
  const release = (data: SignUpData) => signUps.release(s.tokenHash, data, new Date(), s.expiresAt);
  /** 受け取った印を済んだ印にする。会員はもうできているので、書き換えられなくても登録は完了とする（印は処理中のまま残る） */
  const finish = () =>
    signUps.finish(s.tokenHash).catch(() => {
      c.var.emit({ event: "signup.finish_failed" });
    });
  /**
   * 思いがけない失敗。会員ができていない（調べて確かめられた）ときだけ、途中の情報を戻す。会員ができた後の失敗（ログイン状態を
   * 作れなかったなど）なら、登録は済んでいるので、ログインしてもらう
   */
  const failed = async (error: unknown) => {
    if (!(await c.var.store.users.emailTaken(email))) {
      await release(s.data);
      throw error;
    }
    c.var.emit({ event: "signup.complete_failed" });
    await finish();
    return c.redirect("/?error=signup_registered");
  };
  let res: Response;
  try {
    res = await c.get("auth").api.completeSignUp({
      body: { email, ...fields, username: s.data.username, ...(s.data.account ? { account: s.data.account } : {}) },
      headers: authHeaders(c),
      asResponse: true,
    });
  } catch (error) {
    return failed(error);
  }
  if (!res.ok) {
    const { code } = await apiError(res);
    // 確かめたあとに、ほかの会員が同じ番号を登録した。確かめたメールアドレスは残し（コードは使い切っているため）、
    // 番号を直して送れば、コードを入れ直さずに登録できるようにする
    if (code === SIGNUP_PHONE_TAKEN) {
      const { entered: _entered, ...rest } = s.data;
      const data: SignUpData = { ...rest, email, codeVerified: true };
      await release(data);
      return signUpPage(c, data, { ...fields, phone: fields.phoneNumber }, phoneTakenError(c.env.config));
    }
    // ほかの端末などで、先に同じメールアドレス・同じ LINE・Google のアカウントの登録が済んだ。この登録の途中の情報は使えない
    if (code === SIGNUP_EMAIL_TAKEN || code === SIGNUP_ACCOUNT_TAKEN) {
      await discardSignUp(c, s.tokenHash);
      if (s.data.draftIcon) await c.var.icons.remove(s.data.draftIcon, true);
      return c.redirect(`/?error=${code === SIGNUP_EMAIL_TAKEN ? "signup_registered" : "signup_account_registered"}`);
    }
    return failed(new Error(`新規登録を完了できませんでした（${res.status}）`));
  }
  await finish();
  const iconFailed = await finishIcon(c, s, res);
  // 登録の完了を、確認済みメールアドレスに知らせる
  sendLater(c)(accountRegisteredMail(c.env.config, email, formatJst(new Date())), "会員登録完了通知");
  return redirectWithCookies(
    c,
    iconFailed ? "/mypage?done=registered-icon-failed" : "/mypage?done=registered",
    res.headers,
  );
}

/**
 * 入力したメールアドレスにコードを送る。ほかの会員のアドレスなら、コードの代わりにお知らせを送る（画面の応答は同じ）。
 * notified は、お知らせを送ったか（確かめの画面で、どちらのコードを確かめるかに使う）
 */
async function sendCode(c: C, s: Active, email: string, to: "entered" | "known") {
  const notified = await c.var.store.users.emailTaken(email);
  const result: SendResult = notified
    ? await sendSignUpTakenNotice(c, email, providerLabel(s.data), to)
    : await sendLoginCode(c, email, to);
  return { result, notified };
}

signup.get("/signup", async (c) => {
  const s = await activeSignUp(c);
  if (s instanceof Response) return s;
  return signUpPage(c, s.data, initialValues(s.data));
});

signup.get("/signup/icon", async (c) => {
  const s = await activeSignUp(c);
  if (s instanceof Response || !s.data.draftIcon) return c.notFound();
  const body = await c.var.icons.draft(s.data.draftIcon);
  return body
    ? c.body(body, 200, { "Content-Type": "image/webp", "Cache-Control": "private, no-store" })
    : c.notFound();
});
signup.post(
  "/signup",
  bodyLimit({
    maxSize: profileLimit,
    onError: async (c) => {
      const s = await activeSignUp(c);
      return s instanceof Response ? s : signUpPage(c, s.data, initialValues(s.data), errorOn("icon", tooBig));
    },
  }),
  async (c) => {
    const s = await activeSignUp(c);
    if (s instanceof Response) return s;
    const raw = await c.req.parseBody();
    const values = signUpForm.parse(raw);
    const profile = publicForm.safeParse(raw);
    if (!profile.success)
      return signUpPage(c, s.data, shownValues(values), errorOn("icon", "入力を確認してください。"));
    const { username, icon, removeIcon } = profile.data;
    const name = publicName(username, s.data.username);
    const needEmail = !s.data.email;
    const errors = await signUpErrors(c, values, needEmail);
    const fields = memberFields(values);
    errors.push(...name.errors);
    const failure = await changeDraft(c, s, name, icon, removeIcon, raw["iconVersion"]);
    if (failure)
      return signUpPage(
        c,
        { ...s.data, username: name.username },
        shownValues(values),
        [...errors, ...errorOn("icon", failure.message)],
        failure.status,
      );
    if (errors.length || !fields)
      return signUpPage(c, { ...s.data, username: name.username }, shownValues(values), errors);
    if (s.data.email) return complete(c, s, s.data.email, fields);

    // メールアドレスをコードで確かめる（LINE など）。入力を直して送り直したとき、送り先が同じで、前のコードがまだ使えるなら
    // 送り直さない
    const prev = s.data.entered;
    let sent: { sentAt: number; notified: boolean } | null =
      prev?.email === values.email && reusableAt(prev.sentAt) !== undefined
        ? { sentAt: prev.sentAt, notified: prev.notified }
        : null;
    if (!sent) {
      const { result, notified } = await sendCode(c, s, values.email, "entered");
      const error = sendError(result);
      if (error) return signUpPage(c, s.data, shownValues(values), errorOn("email", error));
      sent = { sentAt: Date.now(), notified };
    }
    const entered = { ...fields, email: values.email, sentAt: sent.sentAt, notified: sent.notified };
    await saveSignUp(c, s.tokenHash, { ...s.data, editing: undefined, entered });
    return c.redirect("/signup/verify");
  },
);

async function verifyPage(c: C, entered: SignUpEntered, state: CodeState = {}) {
  return render(
    c,
    "確認コードの入力",
    signUpVerifyBody({ email: maskEmail(entered.email), emailWait: await emailWait(c, entered.email), ...state }),
    { status: state.errors?.length ? 400 : 200, resend: true, form: true },
  );
}

/** コードを入力する段階の登録の途中の情報。無ければ入力の画面へ回す */
async function enteredSignUp(c: C): Promise<(Active & { entered: SignUpEntered }) | Response> {
  const s = await activeSignUp(c);
  if (s instanceof Response) return s;
  return s.data.entered && !s.data.editing ? { ...s, entered: s.data.entered } : c.redirect("/signup");
}

signup.get("/signup/verify", async (c) => {
  const s = await enteredSignUp(c);
  if (s instanceof Response) return s;
  return verifyPage(c, s.entered);
});

signup.post("/signup/resend", async (c) => {
  const s = await enteredSignUp(c);
  if (s instanceof Response) return s;
  const { result, notified } = await sendCode(c, s, s.entered.email, "known");
  if (result.kind === "sent") {
    await saveSignUp(c, s.tokenHash, { ...s.data, entered: { ...s.entered, sentAt: Date.now(), notified } });
  }
  return verifyPage(c, s.entered, { errors: errorOn("otp", sendError(result)), notice: resendNotice(result) });
});

/**
 * 入力したメールアドレスのコードを確かめる。verified は本人のアドレスで会員がいない、registered は本人のアドレスだが
 * 確かめるあいだに同じアドレスの会員ができた（ほかの画面で登録が済んだなど）、error は画面に出す文
 */
type Verdict = { kind: "verified" } | { kind: "registered" } | { kind: "error"; message: string };

async function verifyCode(c: C, entered: SignUpEntered, otp: string): Promise<Verdict> {
  const { email } = entered;
  // お知らせを送った（ほかの会員のアドレス）ときは、送らずに作ったコードを確かめるだけにして、会員を作らず・ログインも
  // させず、会員のいないアドレスと同じ文（違う・間違えすぎ・期限切れ）を返す。正しくても違うと返す
  if (entered.notified) {
    const {
      res,
      err: { code },
    } = await checkCode(c, "member", () =>
      c.var.auth.api.checkVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE, otp }, asResponse: true }),
    );
    return { kind: "error", message: otpError(res.ok ? "INVALID_OTP" : code) };
  }
  // 会員のいないアドレスなら、Better Auth はコードを確かめて消したあと、会員を作るところで止める（SIGNUP_REQUIRED）
  const {
    res,
    err: { code },
  } = await checkCode(c, "member", () =>
    c.var.auth.api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true }),
  );
  if (res.ok) {
    // 確かめるあいだに同じアドレスの会員ができ、そのログインになった。ここではログインさせず、できたログイン状態は消す
    const token = await sessionToken(res);
    if (token) await c.var.store.sessions.removeByToken(token);
    return { kind: "registered" };
  }
  return code === SIGNUP_REQUIRED ? { kind: "verified" } : { kind: "error", message: otpError(code) };
}

signup.post("/signup/verify", async (c) => {
  const s = await enteredSignUp(c);
  if (s instanceof Response) return s;
  const { otp } = await readForm(c, otpForm);
  const invalid = checkFields([codeField("otp")], { otp });
  if (invalid.length) return verifyPage(c, s.entered, { errors: invalid, otp });
  const verdict = await verifyCode(c, s.entered, otp);
  if (verdict.kind === "error") return verifyPage(c, s.entered, { errors: errorOn("otp", verdict.message), otp });
  if (verdict.kind === "registered") {
    await cancelSignUp(c, s.tokenHash, s.data.draftIcon);
    return c.redirect("/?error=signup_registered");
  }
  const { email, sentAt: _sentAt, notified: _notified, ...fields } = s.entered;
  return complete(c, s, email, fields);
});

// 登録をやめる。登録の途中の情報を消し、ログイン画面に戻る（会員はまだ作られていない）。やめたと答えるのは、その登録から会員を
// 作らないと言い切れるとき（途中の情報を消せたか、取り消し・期限切れでもう無い）だけ。登録を完了する処理が先に受け付けて
// いれば（済んだ後も）断り、Cookie が無くてどの登録か分からなければ何も言わない
signup.post("/signup/cancel", async (c) => {
  const s = await readSignUp(c);
  if (s.kind === "none") return c.redirect("/");
  const cancelled = s.kind === "active" ? await cancelSignUp(c, s.tokenHash, s.data.draftIcon) : s.kind === "expired";
  return c.redirect(cancelled ? "/?done=signup_cancelled" : BUSY);
});

async function finishIcon(c: C, s: Active, res: Response) {
  // LINE・Google の画像をアイコンに取り込む（取り込めなくても登録は終わっている）
  let iconFailed = false;
  if (s.data.picture || s.data.draftIcon) {
    // 会員はもうできているので、応答から会員の ID を読めなくても、取り込みを飛ばして完了の画面へ進む
    const done = completed.safeParse(
      await res
        .clone()
        .json()
        .catch(() => null),
    );
    if (s.data.draftIcon) {
      const draft = s.data.draftIcon;
      let attached = false;
      try {
        if (done.success) {
          const key = await c.var.icons.publish(draft);
          if (key) {
            attached = !!(await c.var.store.users.swapIcon(done.data.userId, key).catch(() => null));
            if (!attached) await c.var.icons.remove(key);
          }
        }
      } catch {
        c.var.emit({ event: "icon.publish_failed" });
      }
      await c.var.icons.remove(draft, true);
      iconFailed = !attached;
    } else if (done.success && s.data.picture) {
      await importIcon({ icons: c.var.icons, users: c.var.store.users }, done.data.userId, s.data.picture, c.var.emit);
    }
  }
  return iconFailed;
}

async function changeDraft(
  c: C,
  s: Active,
  name: ReturnType<typeof publicName>,
  icon: File | undefined,
  removeIcon: string | undefined,
  shownIcon: unknown,
) {
  // 選択・解除がなければ、その画面で確認した一時画像だけを引き継ぐ。
  const keepIcon = !icon && !removeIcon;
  if (keepIcon && shownIcon !== (await iconVersion(s.data)))
    return {
      message: "別の画面でアイコンが変更されました。画像を確認してもう一度送信してください。",
      status: 400 as const,
    };
  const previous = s.data.username;
  if (!name.errors.length) s.data.username = name.username || undefined;
  if (keepIcon && previous === s.data.username) return null;
  const old = s.data.draftIcon;
  const saved = icon ? await uploadIcon(c, icon, "signup-icon:" + s.tokenHash, true) : null;
  if (saved && "message" in saved) return saved;
  if (!keepIcon) {
    delete s.data.picture;
    delete s.data.socialIcon;
    s.data.draftIcon = saved?.key;
  }
  // 入力を直している間は公開名と画像を一緒に保持し、前の確認画面からの登録を止める。
  // 同じ宛先に4分以内なら再送しないよう、前回の入力と送信時刻は残す。
  await saveSignUp(c, s.tokenHash, { ...s.data, editing: true });
  if (old && old !== s.data.draftIcon) await c.var.icons.remove(old, true);
  return null;
}
