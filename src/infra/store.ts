// D1 の読み書きをまとめて渡す（リクエストごとに作る）。SQL はこの下の db/ にだけ書く
import { deviceStore } from "./db/devices.ts";
import { passkeyStore, sessionStore } from "./db/credentials.ts";
import { signUpStore } from "./db/signups.ts";
import { throttleStore } from "./db/throttle.ts";
import { userStore } from "./db/users.ts";

export const createStore = (db: D1Database) => ({
  users: userStore(db),
  devices: deviceStore(db),
  passkeys: passkeyStore(db),
  sessions: sessionStore(db),
  throttle: throttleStore(db),
  signUps: signUpStore(db),
});

export type Store = ReturnType<typeof createStore>;
