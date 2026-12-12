// お名前（姓・名と、その読みのセイ・メイ）の変更
import { Hono } from "hono";
import { cleanKana, kanaError } from "../../domain/kana.ts";
import { cleanName } from "../../domain/member.ts";
import type { AppEnv } from "../../http/context.ts";
import { kanaForm, nameForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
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
  );
});

profile.post("/profile", async (c) => {
  const s = await requireFresh(c, "/profile", PURPOSE);
  if (s instanceof Response) return s;
  const raw = await readForm(c, profileForm);
  const familyName = cleanName(raw.familyName);
  const givenName = cleanName(raw.givenName);
  const familyNameKana = cleanKana(raw.familyNameKana);
  const givenNameKana = cleanKana(raw.givenNameKana);
  if (!familyName || !givenName || !familyNameKana || !givenNameKana) {
    const errors = [
      !familyName || !givenName ? "姓と名を、それぞれ30文字以内で入力してください。" : null,
      kanaError("セイ", raw.familyNameKana),
      kanaError("メイ", raw.givenNameKana),
    ].filter((e) => e !== null);
    return render(c, PURPOSE, profileBody({ values: raw, errors, backHref: "/mypage" }), { status: 400 });
  }
  await c.var.store.users.saveName(s.user.id, familyName, givenName);
  await c.var.store.users.saveKana(s.user.id, familyNameKana, givenNameKana);
  return c.redirect("/mypage?done=profile");
});
