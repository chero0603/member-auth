// サービス管理者の画面: 事業者の作成・停止・再開と、代表者の招待・取り消し
import { Hono } from "hono";
import { z } from "zod";
import { type InvitationState, invitationState, TENANT_ROLES } from "../../domain/tenant.ts";
import { tenantInviteMail } from "../../domain/mail.ts";
import { formatJst } from "../../domain/ua.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkFields, errorOn, type FieldError, FIELDS } from "../../http/fields.ts";
import { emailForm, readForm, tenantForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { actorOf } from "../../http/actor.ts";
import { requireAdmin } from "./session.ts";
import { tenantBody, tenantsBody } from "./views.ts";

export const tenants = new Hono<AppEnv>();

const TENANTS = "/admin/tenants";
const DONE_NOTICES = new Map(
  Object.entries({
    created: "事業者を作成しました。代表者を招待してください。",
    invited:
      "招待のメールを送りました。メールにリンクは入っていないので、事業者の画面のアドレスを本人に直接伝えてください。",
    cancelled: "招待を取り消しました。",
    disabled: "事業者を停止しました。",
    enabled: "事業者を再開しました。",
    failed: "操作できませんでした。今の状態を確かめて、もう一度お試しください。",
  }),
);
const INVITATION_LABELS: Record<InvitationState, string> = {
  pending: "参加待ち",
  expired: "期限切れ",
  accepted: "参加済み",
  canceled: "取り消し済み",
};
const tenantStatus = (t: { disabledAt: Date | null }) => (t.disabledAt ? "停止中" : "利用中");
/** どの画面・操作も、10 分以内のパスキーでの確認を求める（連絡先を見せ、事業者の利用を変えるため） */
const guard = (c: C, next = TENANTS) => requireAdmin(c, { fresh: true, next });

const tenantsPage = async (c: C, errors: FieldError[] = [], name = "") => {
  const list = (await c.var.store.tenants.list()).map((t) => ({ ...t, status: tenantStatus(t) }));
  return render(c, "事業者", tenantsBody({ tenants: list, errors, name }), {
    form: true,
    status: errors.length ? 400 : 200,
  });
};

const notFound = (c: C) => c.text("事業者が見つかりません。", 404);

const tenantPage = async (c: C, id: string, errors: FieldError[] = [], email = "") => {
  const found = await c.var.store.tenants.find(id);
  if (!found) return notFound(c);
  const done = c.req.query("done") ?? "";
  const body = tenantBody({
    tenant: { ...found, status: tenantStatus(found), disabled: found.disabledAt !== null },
    members: found.members.map((m) => ({ email: m.email, role: TENANT_ROLES[m.role] })),
    invitations: found.invitations.map((i) => {
      const state = invitationState(i);
      return {
        ...i,
        role: TENANT_ROLES[i.role],
        status: INVITATION_LABELS[state],
        expires: formatJst(i.expiresAt),
        cancellable: state === "pending",
      };
    }),
    errors,
    email,
    notice: DONE_NOTICES.get(done) ?? null,
    failed: done === "failed",
    staffLoginUrl: `${c.env.config.baseUrl}/staff/login`,
  });
  return render(c, found.name, body, { form: true, status: errors.length ? 400 : 200 });
};

tenants.get(TENANTS, async (c) => {
  const s = await guard(c);
  return s instanceof Response ? s : tenantsPage(c);
});

tenants.post(TENANTS, async (c) => {
  const s = await guard(c);
  if (s instanceof Response) return s;
  const { name } = await readForm(c, tenantForm);
  const invalid = checkFields([FIELDS.tenantName], { name });
  if (invalid.length) return tenantsPage(c, invalid, name);
  const id = await c.var.store.tenants.create(name, actorOf(c, "admin", s.user.id));
  return c.redirect(`${TENANTS}/${id}?done=created`);
});

tenants.get(`${TENANTS}/:id`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${TENANTS}/${id}`);
  return s instanceof Response ? s : tenantPage(c, id);
});

tenants.post(`${TENANTS}/:id/invite`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${TENANTS}/${id}`);
  if (s instanceof Response) return s;
  const { email } = await readForm(c, emailForm);
  const invalid = checkFields([FIELDS.email], { email });
  if (invalid.length) return tenantPage(c, id, invalid, email);
  // Better Auth がコードを送れない形（ピリオドの連続など）は、招待しても参加できない
  if (!z.email().safeParse(email).success)
    return tenantPage(
      c,
      id,
      errorOn("email", "このメールアドレスは使えません。別のメールアドレスを入力してください。"),
      email,
    );
  const found = await c.var.store.tenants.find(id);
  if (!found) return notFound(c);
  if (!(await c.var.store.tenants.invite(id, email, actorOf(c, "admin", s.user.id))))
    return c.redirect(`${TENANTS}/${id}?done=failed`);
  await c.var.queueMail(tenantInviteMail(c.env.config, email, found.name, "owner"));
  return c.redirect(`${TENANTS}/${id}?done=invited`);
});

tenants.post(`${TENANTS}/:id/invitations/:invitationId/cancel`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${TENANTS}/${id}`);
  if (s instanceof Response) return s;
  const changed = await c.var.store.tenants.cancelInvite(
    id,
    c.req.param("invitationId"),
    actorOf(c, "admin", s.user.id),
  );
  return c.redirect(`${TENANTS}/${id}?done=${changed ? "cancelled" : "failed"}`);
});

tenants.post(`${TENANTS}/:id/:operation{disable|enable}`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${TENANTS}/${id}`);
  if (s instanceof Response) return s;
  const disable = z.enum(["disable", "enable"]).parse(c.req.param("operation")) === "disable";
  const changed = await c.var.store.tenants.setDisabled(id, disable, actorOf(c, "admin", s.user.id));
  return c.redirect(`${TENANTS}/${id}?done=${changed ? (disable ? "disabled" : "enabled") : "failed"}`);
});
