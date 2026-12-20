// 事業者スタッフの画面: ログイン、招待への参加、所属する事業者の画面、パスキーの登録
import { Hono } from "hono";
import { canOpenTenant, TENANT_ROLES } from "../../domain/tenant.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { redirectWithCookies } from "../../http/auth-response.ts";
import { codeLogin } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { render } from "../../http/render.ts";
import { NOTICE_OTP_TYPE } from "../../http/send-code.ts";
import { requireStaff, staffReturnPath } from "./session.ts";
import {
  staffHomeBody,
  staffLoginBody,
  staffPasskeyBody,
  staffTenantBody,
  staffTenantUnavailableBody,
} from "./views.ts";

export const staff = new Hono<AppEnv>();

const DONE_NOTICES = new Map(
  Object.entries({
    joined: "事業者に参加しました。",
    passkey: "パスキーを登録しました。次からはパスキーでログインできます。",
    failed:
      "参加できませんでした。招待の期限が切れたか、取り消された可能性があります。招待した方にお問い合わせください。",
  }),
);

const loginPage = (c: C, errors: FieldError[] = [], email = "") => {
  const { turnstileSiteKey } = c.env.config;
  const next = staffReturnPath(c.req.query("next"));
  return render(c, "事業者の画面にログイン", staffLoginBody({ next, email, errors, turnstileSiteKey }), {
    turnstile: Boolean(turnstileSiteKey),
    passkey: true,
    form: true,
    status: errors.length ? 400 : 200,
  });
};

staff.get("/staff/login", (c) => loginPage(c));

// コードを使えるのは、スタッフのアカウントがある人と、使える招待がある人だけ。はじめての人は、照合に通るとアカウントができる
staff.route(
  "/",
  codeLogin({
    path: "/staff/login",
    throttle: "staff",
    canUseCode: (c, email) => c.var.store.memberships.canUseCode(email),
    send: async (c, email, allowed) => {
      const { api } = c.var.staffAuth;
      if (allowed) await api.sendVerificationOTP({ body: { email, type: "sign-in" } });
      else await api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });
    },
    verify: (c, email, otp, allowed) => {
      const { api } = c.var.staffAuth;
      return allowed
        ? api.signInEmailOTP({ body: { email, otp }, headers: c.req.raw.headers, asResponse: true })
        : api.checkVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE, otp }, asResponse: true });
    },
    loginPage,
    done: "/staff",
  }),
);

/** 開けるのは、パスキーの登録とログインに使う API だけ。ほかの Better Auth の API は、画面の処理からだけ呼ぶ */
staff.on(
  ["GET", "POST"],
  "/staff/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}",
  (c) => c.var.staffAuth.handler(c.req.raw),
);

staff.post("/staff/logout", async (c) => {
  const res = await c.var.staffAuth.api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/staff/login", res.headers);
});

staff.get("/staff", async (c) => {
  const s = await requireStaff(c);
  if (s instanceof Response) return s;
  const { tenants, invitations } = await c.var.store.memberships.forStaff(s.user.id, s.user.email);
  const done = c.req.query("done") ?? "";
  const body = staffHomeBody({
    email: s.user.email,
    tenants: tenants.map((t) => ({ ...t, disabled: t.disabledAt !== null, role: TENANT_ROLES[t.role] })),
    invitations,
    notice: DONE_NOTICES.get(done) ?? null,
    failed: done === "failed",
  });
  return render(c, "事業者の画面", body);
});

staff.post("/staff/invitations/:id/accept", async (c) => {
  const s = await requireStaff(c);
  if (s instanceof Response) return s;
  const res = await c.var.staffAuth.api.acceptInvitation({
    body: { invitationId: c.req.param("id") },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  return c.redirect(`/staff?done=${res.ok ? "joined" : "failed"}`);
});

staff.get("/staff/t/:id", async (c) => {
  const s = await requireStaff(c, { next: `/staff/t/${c.req.param("id")}` });
  if (s instanceof Response) return s;
  const membership = await c.var.store.memberships.membership(s.user.id, c.req.param("id"));
  if (!membership || !canOpenTenant(membership))
    return render(c, "この事業者の画面は使えません", staffTenantUnavailableBody(), { status: 404 });
  return render(c, membership.name, staffTenantBody({ name: membership.name, role: TENANT_ROLES[membership.role] }));
});

staff.get("/staff/passkey", async (c) => {
  const s = await requireStaff(c, { fresh: true, next: "/staff/passkey" });
  if (s instanceof Response) return s;
  return render(c, "パスキーの登録", staffPasskeyBody(deviceLabel(c.req.header("user-agent"))), { passkey: true });
});
