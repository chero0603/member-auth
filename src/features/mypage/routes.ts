// マイページ
import { bodyLimit } from "hono/body-limit";
import { ICON_DELETE_UNAVAILABLE, ICON_UNAVAILABLE } from "../../domain/icon.ts";
import { publicForm, publicName, profileLimit, tooBig, uploadIcon } from "../../http/public-profile.ts";
import type { C, Session } from "../../http/context.ts";
import type { MypageView } from "./views.ts";
import { Hono } from "hono";
import { isPlaceholderEmail } from "../../domain/email.ts";
import type { AppConfig } from "../../config.ts";
import {
  canRemove,
  canUseEmailLogin,
  type LinkedAccount,
  mailEnabled,
  type Member,
  otherLoginsPhrase,
  phoneOf,
  recommendsOtherLogins,
} from "../../domain/member.ts";
import { deviceLabel, formatJst } from "../../domain/ua.ts";
import { loginError } from "../../http/auth-response.ts";
import type { AppEnv } from "../../http/context.ts";
import { currentDeviceHash, loadAccounts } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { getSession } from "../../http/session.ts";
import { type MethodRow, mypageBody } from "./views.ts";

export const mypage = new Hono<AppEnv>();

// クエリのコードで引くので、Object.prototype の名前（constructor など）が当たらないよう Map にする
const NOTICES = new Map(
  Object.entries({
    "public-profile": "公開プロフィールを更新しました。",
    linked: "ログイン方法を追加しました。",
    unlinked: "ログイン方法を解除しました。",
    passkey: "顔・指紋でログインできるようにしました。",
    "passkey-deleted": "パスキーを削除しました。",
    email: "メールアドレスを登録しました。",
    phone: "電話番号を登録しました。",
    profile: "お名前を変更しました。",
    "registered-icon-failed": "会員登録が完了しました。アイコンを保存できなかったため、もう一度選んでください。",
    registered:
      "会員登録が完了しました。「顔・指紋でログインできるようにする」を押すと、次回から簡単にログインできます。",
    revoked: "ほかの端末をログアウトしました。",
  }),
);

/** ログイン方法の一覧（登録済みか、押せる操作） */
function methodRows(config: AppConfig, user: Member, accounts: LinkedAccount[]): MethodRow[] {
  const enabled = config.providers;
  const methods: MethodRow[] = [];
  for (const [id, name] of [
    ["line", "LINE"],
    ["google", "Google"],
  ] as const) {
    const linked = accounts.some((a) => a.providerId === id);
    if (!enabled[id] && !linked) continue;
    methods.push(
      linked
        ? {
            name,
            status: "登録済み",
            action: canRemove(config, user, accounts, id)
              ? { href: `/unlink/${id}`, label: "解除", danger: true }
              : undefined,
          }
        : { name, status: "未登録", action: enabled[id] ? { href: `/link/${id}`, label: "登録する" } : undefined },
    );
  }
  if (mailEnabled(config)) {
    methods.push(
      canUseEmailLogin(config, user)
        ? { name: "メールアドレス", status: "登録済み", action: { href: "/email/change", label: "変更" } }
        : { name: "メールアドレス", status: "未登録", action: { href: "/email/change", label: "登録する" } },
    );
  }
  return methods;
}

mypage.get("/mypage", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  return showPage(c, s);
});
async function showPage(c: C, s: Session, edit?: MypageView["edit"], status?: 400 | 429 | 503) {
  const { user, session } = s;
  const accounts = await loadAccounts(c);
  const passkeys = await c.var.store.passkeys.list(user.id);
  const sessions = await c.var.store.sessions.listActive(user.id, new Date());
  const newDevices = await c.var.store.devices.recentNew(
    user.id,
    new Date(Date.now() - 7 * 864e5),
    (await currentDeviceHash(c)) ?? "",
  );

  const methods = methodRows(c.env.config, user, accounts);

  return render(
    c,
    "マイページ",
    mypageBody({
      username: user.username ?? "",
      edit,
      iconKey: user.iconKey ?? null,
      name: user.familyName && user.givenName ? `${user.familyName} ${user.givenName}` : user.name,
      kana: user.familyNameKana && user.givenNameKana ? `${user.familyNameKana} ${user.givenNameKana}` : null,
      email: isPlaceholderEmail(user.email) ? null : user.email,
      phone: phoneOf(user),
      createdAt: formatJst(new Date(user.createdAt)).replace(/\s*\d{1,2}:\d{2}$/, ""),
      methods,
      passkeys: passkeys.map((p) => ({
        id: p.id,
        name: p.name || "パスキー",
        createdAt: p.createdAt ? formatJst(new Date(p.createdAt)).replace(/\s*\d{1,2}:\d{2}$/, "") : "",
        singleDevice: !p.backedUp,
      })),
      canAddPasskey: true,
      recommendOthers: recommendsOtherLogins(c.env.config, user, accounts, passkeys.length)
        ? otherLoginsPhrase(c.env.config)
        : null,
      sessions: sessions.map((r) => ({
        label: deviceLabel(r.userAgent),
        lastUsed: formatJst(new Date(r.updatedAt)),
        current: r.id === session.id,
      })),
      newDevices: newDevices.map((d) => ({ label: d.label, when: formatJst(new Date(d.notifiedAt)) })),
      notice: edit ? null : (NOTICES.get(c.req.query("done") ?? "") ?? null),
      error: c.req.query("error") ? loginError(c.req.query("error")) : null,
    }),
    { form: true, icon: true, status },
  );
}

const iconError = (c: C, s: Session, message: string, status: 400 | 429 | 503, username = s.user.username ?? "") =>
  showPage(c, s, { username, errors: [{ field: "icon", message }] }, status);
mypage.post(
  "/mypage/public-profile",
  bodyLimit({
    maxSize: profileLimit,
    onError: async (c) => {
      const s = await getSession(c);
      return s ? iconError(c, s, tooBig, 400) : c.redirect("/");
    },
  }),
  async (c) => {
    const s = await getSession(c);
    if (!s) return c.redirect("/");
    const form = publicForm.safeParse(await c.req.parseBody());
    if (!form.success) return iconError(c, s, "入力を確認してください。", 400);
    const { icon, removeIcon } = form.data;
    const { username, errors } = publicName(form.data.username, s.user.username);
    if (errors.length) return showPage(c, s, { username, errors }, 400);
    const userId = s.user.id;
    const { users } = c.var.store;
    if (!icon && !removeIcon) {
      if (form.data.username !== undefined) await users.saveUsername(userId, username || null);
    } else {
      return updateIcon(c, s, icon, form.data.username === undefined ? undefined : username);
    }
    return c.redirect("/mypage?done=public-profile#public-profile");
  },
);

mypage.post("/sessions/revoke-others", async (c) => {
  if (!(await getSession(c))) return c.redirect("/");
  await c.get("auth").api.revokeOtherSessions({ headers: c.req.raw.headers });
  return c.redirect("/mypage?done=revoked");
});

async function updateIcon(c: C, s: Session, icon: File | undefined, username: string | undefined) {
  const userId = s.user.id;
  const { users } = c.var.store;
  const saved = icon ? await uploadIcon(c, icon, "icon:" + userId, false) : null;
  if (saved && "message" in saved) return iconError(c, s, saved.message, saved.status, username);
  const key = saved?.key ?? null;
  const name = username === "" ? null : username;
  const swapped = await users.swapIcon(userId, key, name).catch(() => undefined);
  if (!swapped) {
    if (key) await c.var.icons.remove(key);
    return swapped === null ? c.redirect("/") : iconError(c, s, ICON_UNAVAILABLE, 503, username);
  }
  if (swapped.previous) {
    const removed = await c.var.icons.remove(swapped.previous);
    if (!removed && !key) return undoRemoval(c, s, swapped.previous, swapped.previousName, name);
  }
  return c.redirect("/mypage?done=public-profile#public-profile");
}
async function undoRemoval(c: C, s: Session, key: string, previous: string | null, name: string | null | undefined) {
  await c.var.store.users.undoRemoval(s.user.id, key, previous, name === undefined ? previous : name);
  return iconError(c, s, ICON_DELETE_UNAVAILABLE, 503, name === undefined ? (previous ?? "") : (name ?? ""));
}
