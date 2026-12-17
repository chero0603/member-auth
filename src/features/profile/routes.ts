// お名前（姓・名と、その読みのセイ・メイ）の変更と、公開プロフィール（ユーザーネームとアイコン）

import { Hono } from "hono";

import { normalizeField } from "../../domain/fields.ts";
import { cleanKana } from "../../domain/kana.ts";
import { cleanName } from "../../domain/member.ts";
import type { AppEnv } from "../../http/context.ts";
import { kanaForm, nameForm, readForm } from "../../http/forms.ts";
import { notifyMemberChange } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import { checkFields, FIELDS } from "../../http/fields.ts";
import { profileBody } from "./views.ts";

export const profile = new Hono<AppEnv>();

const PURPOSE = "お名前の変更";
const profileForm = nameForm.extend(kanaForm.shape);

profile.get("/profile", async (c) => {
  const s = await requireFresh(c, "/profile", PURPOSE);
  if (s instanceof Response) return s;
  return render(
    c,
    PURPOSE,
    profileBody({
      values: {
        familyName: s.user.familyName ?? "",
        givenName: s.user.givenName ?? "",
        familyNameKana: s.user.familyNameKana ?? "",
        givenNameKana: s.user.givenNameKana ?? "",
      },
      backHref: "/mypage",
    }),
    { form: true },
  );
});

profile.post("/profile", async (c) => {
  const s = await requireFresh(c, "/profile", PURPOSE);
  if (s instanceof Response) return s;
  const raw = await readForm(c, profileForm);
  const errors = checkFields([FIELDS.familyName, FIELDS.givenName, FIELDS.familyNameKana, FIELDS.givenNameKana], raw);
  const familyName = cleanName(raw.familyName);
  const givenName = cleanName(raw.givenName);
  const familyNameKana = cleanKana(raw.familyNameKana);
  const givenNameKana = cleanKana(raw.givenNameKana);
  if (errors.length || !familyName || !givenName || !familyNameKana || !givenNameKana) {
    // 入力し直しやすいよう、整形した形で欄に戻す
    const values = {
      familyName: normalizeField("name", raw.familyName),
      givenName: normalizeField("name", raw.givenName),
      familyNameKana: normalizeField("kana", raw.familyNameKana),
      givenNameKana: normalizeField("kana", raw.givenNameKana),
    };
    return render(c, PURPOSE, profileBody({ values, errors, backHref: "/mypage" }), { status: 400, form: true });
  }
  const changed =
    familyName !== s.user.familyName ||
    givenName !== s.user.givenName ||
    familyNameKana !== s.user.familyNameKana ||
    givenNameKana !== s.user.givenNameKana;
  await c.var.store.users.saveName(s.user.id, familyName, givenName);
  await c.var.store.users.saveKana(s.user.id, familyNameKana, givenNameKana);
  if (changed) notifyMemberChange(c, s.user, "お名前");
  return c.redirect("/mypage?done=profile");
});

profile.get("/public-profile", async (c) => c.redirect((await getSession(c)) ? "/mypage#public-profile" : "/"));
