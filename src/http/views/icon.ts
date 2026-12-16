// 会員のアイコン（公開プロフィールとマイページで使う）。未設定なら人の形の既定のアイコン（本名の頭文字は使わない）
import { html } from "hono/html";
import type { Html } from "./layout.ts";

/** 配信の URL のパス（src/features/icons/routes.ts） */
export const iconPath = (key: string) => `/icons/${key}.webp`;

export const iconImage = (key: string | null | undefined, size = 96): Html =>
  key
    ? html`<img class="icon" src="${iconPath(key)}" alt="アイコン" width="${size}" height="${size}">`
    : html`<svg class="icon icon-default" viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="アイコン（未設定）"><circle cx="32" cy="32" r="32" fill="#dfe3e8"/><circle cx="32" cy="25" r="11" fill="#8a94a3"/><path d="M11 55a21 17 0 0 1 42 0a32 32 0 0 1-42 0z" fill="#8a94a3"/></svg>`;
