// D1 の読み書きをまとめて渡す（リクエストごとに作る）。SQL はこの下の db/ にだけ書く
import { adminStore } from "./db/admins.ts";
import { auditLogStore } from "./db/audit-log.ts";
import { deviceStore } from "./db/devices.ts";
import { memberStore } from "./db/members.ts";
import { passkeyStore, sessionStore } from "./db/credentials.ts";
import { signUpStore } from "./db/signups.ts";
import { membershipStore, tenantStore } from "./db/tenants.ts";
import { throttleStore } from "./db/throttle.ts";
import { userStore } from "./db/users.ts";

export const createStore = (db: D1Database) => ({
  users: userStore(db),
  devices: deviceStore(db),
  passkeys: passkeyStore(db),
  sessions: sessionStore(db),
  throttle: throttleStore(db),
  signUps: signUpStore(db),
  admins: adminStore(db),
  auditLog: auditLogStore(db),
  tenants: tenantStore(db),
  memberships: membershipStore(db),
  members: memberStore(db),
});

export type Store = ReturnType<typeof createStore>;
