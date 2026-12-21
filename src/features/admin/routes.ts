// サービス管理者の画面: 管理者の招待・停止と、操作の記録。ログインは login.ts、事業者は tenants.ts、会員は members.ts
import { Hono } from "hono";
import { z } from "zod";
import { type AdminStatus, adminStatus } from "../../domain/admin.ts";
import { ACTOR_TYPE_IDS, ACTOR_TYPES } from "../../domain/audit.ts";
import { adminInviteMail } from "../../domain/mail.ts";
import { formatJst } from "../../domain/ua.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkFields, errorOn, type FieldError, FIELDS } from "../../http/fields.ts";
import { emailForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { actorOf } from "../../http/actor.ts";
import { adminLogin } from "./login.ts";
import { members } from "./members.ts";
import { requireAdmin } from "./session.ts";
import { tenants } from "./tenants.ts";
import { type AdminRow, adminHomeBody, adminsBody, auditLogBody } from "./views.ts";

export const admin = new Hono<AppEnv>();

const ADMINS = "/admin/admins";
const DONE_NOTICES = new Map(
  Object.entries({
    invited: "招待のメールを送りました。管理画面のアドレスは、本人に直接伝えてください。",
    cancelled: "招待を取り消しました。",
    disabled: "管理者を停止しました。",
    reset: "パスキーを消しました。7日以内に、本人が登録し直します。",
    failed: "操作できませんでした。今の状態を確かめて、もう一度お試しください。最後の管理者は停止できません。",
  }),
);

admin.route("/", adminLogin);
admin.route("/", tenants);
admin.route("/", members);

admin.get("/admin", async (c) => {
  const s = await requireAdmin(c);
  if (s instanceof Response) return s;
  return render(c, "管理画面", adminHomeBody(s.user.email));
});

const CANCEL = { path: "cancel", label: "招待を取り消す" };
const DISABLE = { path: "disable", label: "停止する" };
const RESET = { path: "reset-passkey", label: "パスキーをやり直す" };
/** 状態ごとの呼び名と、できる操作 */
const STATUSES: Record<AdminStatus, { label: string; operations: AdminRow["operations"] }> = {
  active: { label: "有効", operations: [DISABLE, RESET] },
  invited: { label: "登録待ち", operations: [CANCEL] },
  expired: { label: "登録の期限切れ", operations: [CANCEL] },
  disabled: { label: "停止中", operations: [] },
};

const adminsPage = async (c: C, selfId: string, errors: FieldError[] = [], email = "") => {
  const done = c.req.query("done") ?? "";
  const body = adminsBody({
    admins: (await c.var.store.admins.list()).map((a) => {
      const { label, operations } = STATUSES[adminStatus(a)];
      // 自分のパスキーは、自分ではやり直せない
      return { ...a, status: label, operations: operations.filter((o) => o !== RESET || a.id !== selfId) };
    }),
    errors,
    email,
    notice: DONE_NOTICES.get(done) ?? null,
    failed: done === "failed",
  });
  return render(c, "管理者", body, { form: true, status: errors.length ? 400 : 200 });
};

admin.get(ADMINS, async (c) => {
  const s = await requireAdmin(c, { fresh: true, next: ADMINS });
  return s instanceof Response ? s : adminsPage(c, s.user.id);
});

admin.post(`${ADMINS}/invite`, async (c) => {
  const s = await requireAdmin(c, { fresh: true, next: ADMINS });
  if (s instanceof Response) return s;
  const { email } = await readForm(c, emailForm);
  const invalid = checkFields([FIELDS.email], { email });
  if (invalid.length) return adminsPage(c, s.user.id, invalid, email);
  // Better Auth がコードを送れない形（ピリオドの連続など）は、招待しても参加できない
  if (!z.email().safeParse(email).success)
    return adminsPage(
      c,
      s.user.id,
      errorOn("email", "このメールアドレスは管理画面では使えません。別のメールアドレスを入力してください。"),
      email,
    );
  if (!(await c.var.store.admins.invite(email, actorOf(c, "admin", s.user.id))))
    return adminsPage(c, s.user.id, errorOn("email", "このメールアドレスは、すでに管理者です。"), email);
  await c.var.queueMail(adminInviteMail(c.env.config, email));
  return c.redirect(`${ADMINS}?done=invited`);
});

admin.post(`${ADMINS}/:id/:operation{cancel|disable|reset-passkey}`, async (c) => {
  const s = await requireAdmin(c, { fresh: true, next: ADMINS });
  if (s instanceof Response) return s;
  const { admins } = c.var.store;
  const operations = {
    cancel: { run: admins.cancelInvite, done: "cancelled" },
    disable: { run: admins.disable, done: "disabled" },
    "reset-passkey": { run: admins.resetPasskey, done: "reset" },
  };
  const { run, done } = operations[z.enum(["cancel", "disable", "reset-passkey"]).parse(c.req.param("operation"))];
  const changed = await run(c.req.param("id"), actorOf(c, "admin", s.user.id));
  return c.redirect(`${ADMINS}?done=${changed ? done : "failed"}`);
});

admin.get("/admin/log", async (c) => {
  const s = await requireAdmin(c, { next: "/admin/log" });
  if (s instanceof Response) return s;
  const page = z.coerce.number().int().min(1).max(100_000).catch(1).parse(c.req.query("page"));
  // 決まった値でなければ、その条件では絞り込まない
  const filter = {
    role: z.enum(ACTOR_TYPE_IDS).optional().catch(undefined).parse(c.req.query("role")),
    user: z.string().trim().min(1).max(100).optional().catch(undefined).parse(c.req.query("user")),
  };
  const { entries, hasNext } = await c.var.store.auditLog.list(page, filter);
  const shown = entries.map((e) => ({
    action: e.action,
    // 会員は連絡先を出さず、ID で出す
    actor: { kind: ACTOR_TYPES[e.actorType], name: e.actor, memberId: e.actorType === "member" ? e.actorId : null },
    targetId: e.targetId,
    device: e.device,
    reason: e.reason,
    at: formatJst(new Date(e.createdAt)),
  }));
  const roles = ACTOR_TYPE_IDS.map((id) => ({ id, label: ACTOR_TYPES[id] }));
  return render(c, "操作の記録", auditLogBody({ entries: shown, roles, filter, hasNext, page }));
});
