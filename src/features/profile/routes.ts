// お名前（姓・名と、その読みのセイ・メイ）の変更
import { z } from "zod";
import { Hono } from "hono";
import { normalizeField } from "../../domain/fields.ts";
import { cleanKana } from "../../domain/kana.ts";
import { cleanName } from "../../domain/member.ts";
import type { AppEnv } from "../../http/context.ts";
import { field, kanaForm, nameForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import { checkFields, FIELDS } from "../../http/fields.ts";
import { publicBody, profileBody } from "./views.ts";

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
  await c.var.store.users.saveName(s.user.id, familyName, givenName);
  await c.var.store.users.saveKana(s.user.id, familyNameKana, givenNameKana);
  return c.redirect("/mypage?done=profile");
});

const PUBLIC_TITLE = "公開プロフィール";
profile.get("/public-profile", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  return render(c, PUBLIC_TITLE, publicBody(s.user.username ?? "", c.req.query("saved") === "1"), { form: true });
});
profile.post("/public-profile", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const raw = await readForm(c, z.object({ username: field }));
  const errors = checkFields([FIELDS.username], raw);
  const username = normalizeField("username", raw.username);
  if (errors.length) return render(c, PUBLIC_TITLE, publicBody(username, false, errors), { status: 400, form: true });
  await c.var.store.users.saveUsername(s.user.id, username);
  return c.redirect("/public-profile?saved=1");
});
profile.post("/public-profile/delete", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  await c.var.store.users.saveUsername(s.user.id, null);
  return c.redirect("/public-profile?saved=1");
});
