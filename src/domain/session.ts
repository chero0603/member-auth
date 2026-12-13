import type { AppConfig } from "../config.ts";

/** 重要操作を受け付ける、ログインからの時間（秒）。docs/rules.md「10分ルール」 */
export const FRESH_AGE_SEC = 600;

export const isFresh = (createdAt: Date | string, now = Date.now()) =>
  now - new Date(createdAt).getTime() < FRESH_AGE_SEC * 1000;

/** 端末（ブラウザ）を見分ける Cookie の名前。新しい端末からのログインの判定に使う */
export const deviceCookieName = (config: AppConfig) => (config.secure ? "__Host-mdev" : "mdev");
