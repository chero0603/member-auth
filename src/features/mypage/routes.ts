// マイページ
import { sha256 } from "../../domain/hash.ts";
import { normalizeField } from "../../domain/fields.ts";
import { field, nameForm, kanaForm, phoneForm, readForm, phoneTakenError } from "../../http/forms.ts";
import { checkFields, FIELDS, errorOn, pageError, type FieldError } from "../../http/fields.ts";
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
  type LinkedAccount,
  mailEnabled,
  type Member,
  otherLoginsPhrase,
  phoneOf,
  recommendsOtherLogins,
} from "../../domain/member.ts";
import { deviceLabel, formatJst } from "../../domain/ua.ts";
import { loginError } from "../../http/auth-response.ts";
import { recordMemberAction } from "../../http/actor.ts";
import type { AppEnv } from "../../http/context.ts";
import { currentDeviceHash, loadAccounts, notifyMemberChange, takenCheckLimit } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { getSession, requireFresh } from "../../http/session.ts";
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
    customer: "お客様情報を更新しました。",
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
  return methods;
}

const customerEdit = "/mypage?edit=customer#customer";
const freshCustomer = (c: C) => requireFresh(c, customerEdit, "お客様情報の変更");
const customerForm = nameForm.extend(kanaForm.shape).extend(phoneForm.shape).extend({ revision: field });

function customerValues(user: Member) {
  return {
    familyName: user.familyName ?? "",
    givenName: user.givenName ?? "",
    familyNameKana: user.familyNameKana ?? "",
    givenNameKana: user.givenNameKana ?? "",
    phone: phoneOf(user) ?? "",
  };
}
// 別の画面からの変更を、古い入力で上書きしない。本人確認にはセッションを使う。
const revisionOf = (user: Member) => sha256(JSON.stringify([user.id, customerValues(user)]));

mypage.post("/mypage/customer", async (c) => {
  const s = await freshCustomer(c);
  if (s instanceof Response) return s;
  const raw = await readForm(c, customerForm);
  const revision = await revisionOf(s.user);
  if (raw.revision !== revision) {
    return showPage(c, s, undefined, 400, {
      revision,
      values: customerValues(s.user),
      errors: pageError("登録情報が変わりました。最新の内容を確認して、もう一度入力してください。"),
    });
  }
  const errors = checkFields(
    [FIELDS.familyName, FIELDS.givenName, FIELDS.familyNameKana, FIELDS.givenNameKana, FIELDS.phone],
    raw,
  );
  const values = {
    familyName: normalizeField("name", raw.familyName),
    givenName: normalizeField("name", raw.givenName),
    familyNameKana: normalizeField("kana", raw.familyNameKana),
    givenNameKana: normalizeField("kana", raw.givenNameKana),
    phone: normalizeField("phone", raw.phone),
  };
  const invalid = (errors: FieldError[]) => showPage(c, s, undefined, 400, { revision, values, errors });
  if (errors.length) return invalid(errors);
  const previous = phoneOf(s.user);
  const previousValues = customerValues(s.user);
  const phoneChanged = previous !== values.phone;
  const changed =
    values.familyName !== previousValues.familyName ||
    values.givenName !== previousValues.givenName ||
    values.familyNameKana !== previousValues.familyNameKana ||
    values.givenNameKana !== previousValues.givenNameKana ||
    values.phone !== previousValues.phone;
  if (phoneChanged) {
    const limited = await takenCheckLimit(c);
    if (limited) return invalid(errorOn("phone", limited));
  }
  const now = new Date();
  if (!(await c.var.store.users.saveCustomer(s.user.id, customerValues(s.user), values, now))) {
    return invalid(
      changed && (await c.var.store.users.phoneTaken(values.phone, s.user.id))
        ? phoneTakenError(c.env.config)
        : errorOn("phone", "登録情報が変わりました。マイページを開き直してください。"),
    );
  }
  // 電話番号の変更は、変更の画面（/phone/change）と同じく操作の記録に残す（お名前の変更は残さない）
  if (phoneChanged) await recordMemberAction(c, "account.change_phone", s.user.id);
  if (changed) notifyMemberChange(c, s.user, "お客様情報", now);
  return c.redirect("/mypage?done=customer#customer");
});

mypage.get("/mypage", async (c) => {
  if (c.req.query("edit") === "customer") {
    const s = await freshCustomer(c);
    if (s instanceof Response) return s;
    const { user } = s;
    return showPage(c, s, undefined, 200, {
      revision: await revisionOf(user),
      values: customerValues(user),
      errors: [],
    });
  }
  const s = await getSession(c);
  if (!s) return c.redirect("/");
  return showPage(c, s);
});
async function showPage(
  c: C,
  s: Session,
  edit?: MypageView["edit"],
  status?: 200 | 400 | 429 | 503,
  customer?: MypageView["customer"],
) {
  const { user, session } = s;
  const accounts = await loadAccounts(c);
  const passkeys = await c.var.store.passkeys.list(user.id);
  const sessions = await c.var.store.sessions.listActive(user.id, new Date());
  const history = await c.var.store.auditLog.history(user.id);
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
      customer,
      mailEnabled: mailEnabled(c.env.config),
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
      // 運営（管理者）の操作は「運営」とだけ出し、管理者と理由は出さない
      history: history.map((h) => ({
        action: h.action,
        when: formatJst(new Date(h.createdAt)),
        device: h.actorType === "member" ? (h.device ?? deviceLabel(null)) : "運営",
      })),
      notice: edit || customer ? null : (NOTICES.get(c.req.query("done") ?? "") ?? null),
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
      if (form.data.username !== undefined) {
        const nextUsername = username || null;
        if (nextUsername !== s.user.username) {
          await users.saveUsername(userId, nextUsername);
          notifyMemberChange(c, s.user, "公開プロフィール");
        }
      }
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
  if (publicProfileChanged(s, key, name)) notifyMemberChange(c, s.user, "公開プロフィール");
  return c.redirect("/mypage?done=public-profile#public-profile");
}

const publicProfileChanged = (s: Session, key: string | null, username: string | null | undefined) =>
  key !== s.user.iconKey || (username !== undefined && username !== s.user.username);

async function undoRemoval(c: C, s: Session, key: string, previous: string | null, name: string | null | undefined) {
  await c.var.store.users.undoRemoval(s.user.id, key, previous, name === undefined ? previous : name);
  return iconError(c, s, ICON_DELETE_UNAVAILABLE, 503, name === undefined ? (previous ?? "") : (name ?? ""));
}
