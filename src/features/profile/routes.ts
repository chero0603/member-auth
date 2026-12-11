// お名前の変更
import { Hono } from "hono";
import { cleanName } from "../../domain/member.ts";
import type { AppEnv } from "../../http/context.ts";
import { nameForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { profileBody } from "./views.ts";

export const profile = new Hono<AppEnv>();

profile.get("/profile", async (c) => {
  const s = await requireFresh(c, "/profile", "お名前の変更");
  if (s instanceof Response) return s;
  return render(
    c,
    "お名前の変更",
    profileBody({
      values: { familyName: s.user.familyName ?? "", givenName: s.user.givenName ?? "" },
      backHref: "/mypage",
    }),
  );
});

profile.post("/profile", async (c) => {
  const s = await requireFresh(c, "/profile", "お名前の変更");
  if (s instanceof Response) return s;
  const raw = await readForm(c, nameForm);
  const familyName = cleanName(raw.familyName);
  const givenName = cleanName(raw.givenName);
  if (!familyName || !givenName) {
    return render(
      c,
      "お名前の変更",
      profileBody({ values: raw, error: "姓と名を、それぞれ30文字以内で入力してください。", backHref: "/mypage" }),
      { status: 400 },
    );
  }
  await c.var.store.users.saveName(s.user.id, familyName, givenName);
  return c.redirect("/mypage?done=profile");
});
