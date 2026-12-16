// お名前（姓・名と、その読みのセイ・メイ）の変更と、公開プロフィール（ユーザーネームとアイコン）
import { z } from "zod";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { normalizeField } from "../../domain/fields.ts";
import {
  ICON_BROKEN,
  ICON_DAILY_LIMIT,
  ICON_DAILY_MAX,
  ICON_MAX_BYTES,
  ICON_DELETE_UNAVAILABLE,
  ICON_UNAVAILABLE,
  type IconFailure,
  iconFileError,
  iconPixelsError,
} from "../../domain/icon.ts";
import { cleanKana } from "../../domain/kana.ts";
import { cleanName } from "../../domain/member.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { field, kanaForm, nameForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { getSession, requireFresh } from "../../http/session.ts";
import { checkFields, FIELDS } from "../../http/fields.ts";
import { type PublicView, publicBody, profileBody } from "./views.ts";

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
const SAVED = "/public-profile?saved=1";

/** 公開プロフィールの画面（ユーザーネームの欄の値と、送ったときの誤り） */
const publicPage = (c: C, s: Session, v: Omit<PublicView, "iconKey">, status?: 400 | 429 | 503) =>
  render(c, PUBLIC_TITLE, publicBody({ ...v, iconKey: s.user.iconKey ?? null }), { status, form: true, icon: true });

profile.get("/public-profile", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  return publicPage(c, s, { username: s.user.username ?? "", saved: c.req.query("saved") === "1" });
});
profile.post("/public-profile", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const raw = await readForm(c, z.object({ username: field }));
  const errors = checkFields([FIELDS.username], raw);
  const username = normalizeField("username", raw.username);
  if (errors.length) return publicPage(c, s, { username, saved: false, errors }, 400);
  await c.var.store.users.saveUsername(s.user.id, username);
  return c.redirect(SAVED);
});
profile.post("/public-profile/delete", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  await c.var.store.users.saveUsername(s.user.id, null);
  return c.redirect(SAVED);
});

/** アイコンの誤りを欄のそばに出して、公開プロフィールの画面を返す */
const iconFailed = (c: C, s: Session, message: string, status: 400 | 429 | 503) =>
  publicPage(c, s, { username: s.user.username ?? "", saved: false, errors: [{ field: "icon", message }] }, status);

const iconForm = z.object({ icon: z.union([z.instanceof(File), z.string()]).optional() });

profile.post(
  "/public-profile/icon",
  // 10MB を超える画像は、読み終える前に断る（フォームの区切りの分だけ余裕を持たせる。ファイルの大きさは下で確かめる）
  bodyLimit({
    maxSize: ICON_MAX_BYTES + 64 * 1024,
    onError: async (c) => {
      const s = await getSession(c);
      return s ? iconFailed(c, s, "画像が大きすぎます。10MB 以下の画像を選んでください。", 400) : c.redirect("/");
    },
  }),
  async (c) => {
    const s = await getSession(c);
    if (!s) return c.redirect("/");
    const { icon } = iconForm.parse(await c.req.parseBody());
    const file = icon instanceof File ? icon : new File([], "");
    const problem = iconFileError(file.size, new Uint8Array(await file.slice(0, 16).arrayBuffer()));
    if (problem) return iconFailed(c, s, problem, 400);
    const allowed = await c.var.store.throttle.take([{ key: `icon:${s.user.id}`, limit: ICON_DAILY_LIMIT }]);
    if (!allowed.ok) return iconFailed(c, s, ICON_DAILY_MAX, 429);
    const size = await c.var.icons.size(file);
    if (typeof size === "string") return imagesFailed(c, s, size);
    const tooLarge = iconPixelsError(size.width, size.height);
    if (tooLarge) return iconFailed(c, s, tooLarge, 400);
    const saved = await c.var.icons.save(file);
    if (typeof saved === "string") return imagesFailed(c, s, saved);
    const swapped = await c.var.store.users.swapIcon(s.user.id, saved.key);
    // 変換のあいだに退会していたら、置いた画像を残さない
    if (!swapped) {
      await c.var.icons.remove(saved.key);
      return c.redirect("/");
    }
    // 前の画像を消し損ねたときは、キーをログに出す（運営が手で消す）。新しいアイコンは保存できている
    if (swapped.previous) await c.var.icons.remove(swapped.previous);
    return c.redirect(SAVED);
  },
);

/** Images が断ったときの案内。画像のせいなら別の画像を、それ以外は時間をおいてもらう */
const imagesFailed = (c: C, s: Session, failure: IconFailure) =>
  failure === "broken" ? iconFailed(c, s, ICON_BROKEN, 400) : iconFailed(c, s, ICON_UNAVAILABLE, 503);

profile.post("/public-profile/icon/delete", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const current = s.user.iconKey;
  // 画像を先に消す。消せなければ会員の情報を変えずに断る（画像が残ったまま、アイコンを外したことにしない）
  if (current && !(await c.var.icons.remove(current))) return iconFailed(c, s, ICON_DELETE_UNAVAILABLE, 503);
  const swapped = await c.var.store.users.swapIcon(s.user.id, null);
  // 読んだあとに、ほかの画面でアイコンを変えていたら、その画像も消す
  if (swapped?.previous && swapped.previous !== current) await c.var.icons.remove(swapped.previous);
  return c.redirect(SAVED);
});
