// 新規登録（メールアドレス）。メールのコードで本人を確かめたあと（src/features/login/email.ts）、ここでお名前と電話番号を
// 入力してもらい、そろって確かめられた時点で会員とログイン状態をまとめて作る（README「会員は、必須の情報がそろって確かめられた
// 時点で作る」）。途中でやめても会員は残らない。登録の途中の情報と Cookie は src/http/signup.ts
import { Hono } from "hono";
import type { z } from "zod";
import { normalizeField } from "../../domain/fields.ts";
import { cleanKana } from "../../domain/kana.ts";
import { phoneChangedMail } from "../../domain/mail.ts";
import { cleanName } from "../../domain/member.ts";
import { maskPhone, normalizePhone } from "../../domain/phone.ts";
import { SIGNUP_EMAIL_TAKEN, SIGNUP_PHONE_TAKEN } from "../../domain/signup.ts";
import { formatJst } from "../../domain/ua.ts";
import { apiError, authHeaders, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { kanaForm, nameForm, PHONE_TAKEN, phoneForm, readForm } from "../../http/forms.ts";
import { sendLater, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { getSession } from "../../http/session.ts";
import { endSignUp, readSignUp } from "../../http/signup.ts";
import { checkFields, errorOn, type FieldError, FIELDS } from "../../http/views/fields.ts";
import { signUpBody, type SignUpView } from "./views.ts";

export const signup = new Hono<AppEnv>();

const signUpForm = nameForm.extend(kanaForm.shape).extend(phoneForm.shape);
type SignUpValues = z.infer<typeof signUpForm>;
const SIGNUP_FIELDS = [FIELDS.familyName, FIELDS.givenName, FIELDS.familyNameKana, FIELDS.givenNameKana, FIELDS.phone];

type Active = { email: string; tokenHash: string };

/** 登録の途中の情報。無ければログイン画面（期限が過ぎていれば案内つき）へ、ログイン中ならマイページへ回す */
async function activeSignUp(c: C): Promise<Active | Response> {
  if (await getSession(c)) return c.redirect("/mypage");
  const s = await readSignUp(c);
  if (s.kind === "active") return s;
  return c.redirect(s.kind === "expired" ? "/?error=signup_expired" : "/");
}

const signUpPage = (c: C, email: string, values: SignUpView["values"] = {}, errors: FieldError[] = []) =>
  render(c, "会員情報の登録", signUpBody({ email, values, errors }), {
    status: errors.length ? 400 : 200,
    form: true,
  });

/** 誤りがあったときに欄へ戻す値（入力し直しやすいよう、整形した形にする） */
const shownValues = (values: SignUpValues): SignUpView["values"] => ({
  familyName: normalizeField("name", values.familyName),
  givenName: normalizeField("name", values.givenName),
  familyNameKana: normalizeField("kana", values.familyNameKana),
  givenNameKana: normalizeField("kana", values.givenNameKana),
  phone: normalizeField("phone", values.phone),
});

/** 入力の誤りを、まとめて1回で知らせるために集める。電話番号は、形が正しければほかの会員のものかを確かめる（回数に上限がある） */
async function signUpErrors(c: C, values: SignUpValues): Promise<FieldError[]> {
  const errors = checkFields(SIGNUP_FIELDS, values);
  const phone = normalizePhone(values.phone);
  if (phone && !errors.some((e) => e.field === "phone")) {
    const limited = await takenCheckLimit(c);
    const taken = !limited && (await c.var.store.users.phoneTaken(phone));
    errors.push(...errorOn("phone", limited ?? (taken ? PHONE_TAKEN : null)));
  }
  return errors;
}

/** 確かめた入力を、登録する形にする。どれかが受け付けない形なら null（signUpErrors が誤りを返すので、ここには来ない） */
function memberFields(values: SignUpValues) {
  const fields = {
    familyName: cleanName(values.familyName),
    givenName: cleanName(values.givenName),
    familyNameKana: cleanKana(values.familyNameKana),
    givenNameKana: cleanKana(values.givenNameKana),
    phoneNumber: normalizePhone(values.phone),
  };
  const { familyName, givenName, familyNameKana, givenNameKana, phoneNumber } = fields;
  return familyName && givenName && familyNameKana && givenNameKana && phoneNumber
    ? { familyName, givenName, familyNameKana, givenNameKana, phoneNumber }
    : null;
}

signup.get("/signup", async (c) => {
  const s = await activeSignUp(c);
  if (s instanceof Response) return s;
  return signUpPage(c, s.email);
});

signup.post("/signup", async (c) => {
  const s = await activeSignUp(c);
  if (s instanceof Response) return s;
  const values = await readForm(c, signUpForm);
  const errors = await signUpErrors(c, values);
  const fields = memberFields(values);
  if (errors.length || !fields) return signUpPage(c, s.email, shownValues(values), errors);

  const res = await c
    .get("auth")
    .api.completeSignUp({ body: { email: s.email, ...fields }, headers: authHeaders(c), asResponse: true });
  if (!res.ok) {
    const { code } = await apiError(res);
    // 確かめたあとに、ほかの会員が同じ番号を登録した
    if (code === SIGNUP_PHONE_TAKEN) return signUpPage(c, s.email, shownValues(values), errorOn("phone", PHONE_TAKEN));
    // ほかの端末などで、先に同じメールアドレスの登録が済んだ。この登録の途中の情報は使えないので消す
    if (code === SIGNUP_EMAIL_TAKEN) {
      await endSignUp(c, s.tokenHash);
      return c.redirect("/?error=signup_registered");
    }
    throw new Error(`新規登録を完了できませんでした（${res.status}）`);
  }
  await endSignUp(c, s.tokenHash);
  // 電話番号を登録したことを、確認済みのメールアドレスに知らせる（会員登録のときと同じ。src/usecases/register-phone.ts）
  sendLater(c)(
    phoneChangedMail(c.env.config, s.email, formatJst(new Date()), maskPhone(fields.phoneNumber), true),
    "電話番号の変更通知",
  );
  return redirectWithCookies(c, "/mypage?done=registered", res.headers);
});

// 登録をやめる。登録の途中の情報を消し、ログイン画面に戻る（会員はまだ作られていない）
signup.post("/signup/cancel", async (c) => {
  const s = await readSignUp(c);
  if (s.kind === "active") await endSignUp(c, s.tokenHash);
  return c.redirect("/?done=signup_cancelled");
});
