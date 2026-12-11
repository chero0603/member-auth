// マイページ
import { Hono } from "hono";
import { isPlaceholderEmail } from "../../domain/email.ts";
import type { AppConfig } from "../../config.ts";
import {
  canRemove,
  canUseEmailLogin,
  type LinkedAccount,
  mailEnabled,
  type Member,
  phoneOf,
  smsEnabled,
} from "../../domain/member.ts";
import { formatPhoneOrNull, maskPhone } from "../../domain/phone.ts";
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
    linked: "ログイン方法を追加しました。",
    unlinked: "ログイン方法を解除しました。",
    passkey: "顔・指紋でログインできるようにしました。",
    "passkey-deleted": "パスキーを削除しました。",
    email: "メールアドレスを登録しました。",
    phone: "電話番号を登録しました。",
    profile: "お名前を変更しました。",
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
  const phone = phoneOf(user);
  if (smsEnabled(config)) {
    methods.push(
      phone
        ? {
            name: "電話番号（SMS）",
            status: `登録済み（${maskPhone(phone)}）`,
            action: { href: "/phone/change", label: "変更" },
          }
        : { name: "電話番号（SMS）", status: "未登録", action: { href: "/phone/change", label: "登録する" } },
    );
  }
  return methods;
}

mypage.get("/mypage", async (c) => {
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  const { user, session } = s;
  const accounts = await loadAccounts(c);
  const passkeys = await c.var.store.passkeys.list(user.id);
  const sessions = await c.var.store.sessions.listActive(user.id, new Date());
  const newDevices = await c.var.store.devices.recentNew(
    user.id,
    new Date(Date.now() - 7 * 864e5),
    (await currentDeviceHash(c)) ?? "",
  );

  const phone = phoneOf(user);
  const methods = methodRows(c.env.config, user, accounts);

  return render(
    c,
    "マイページ",
    mypageBody({
      name: user.familyName && user.givenName ? `${user.familyName} ${user.givenName}` : user.name,
      email: isPlaceholderEmail(user.email) ? null : user.email,
      phone: formatPhoneOrNull(phone),
      createdAt: formatJst(new Date(user.createdAt)).replace(/\s*\d{1,2}:\d{2}$/, ""),
      methods,
      passkeys: passkeys.map((p) => ({
        id: p.id,
        name: p.name || "パスキー",
        createdAt: p.createdAt ? formatJst(new Date(p.createdAt)).replace(/\s*\d{1,2}:\d{2}$/, "") : "",
        singleDevice: !p.backedUp,
      })),
      canAddPasskey: true,
      sessions: sessions.map((r) => ({
        label: deviceLabel(r.userAgent),
        lastUsed: formatJst(new Date(r.updatedAt)),
        current: r.id === session.id,
      })),
      newDevices: newDevices.map((d) => ({ label: d.label, when: formatJst(new Date(d.notifiedAt)) })),
      notice: NOTICES.get(c.req.query("done") ?? "") ?? null,
      error: c.req.query("error") ? loginError(c.req.query("error")) : null,
    }),
  );
});

mypage.post("/sessions/revoke-others", async (c) => {
  if (!(await getSession(c))) return c.redirect("/");
  await c.get("auth").api.revokeOtherSessions({ headers: c.req.raw.headers });
  return c.redirect("/mypage?done=revoked");
});
