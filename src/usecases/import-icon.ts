// 新規登録で、LINE・Google の画像をアイコンに取り込む（docs/rules.md「ユーザーネームとアイコン」）。
// 取れない・画像でない・変換できないときは、何もせずに終える。大きさ・形式の扱いは、
// 自分で登録したとき（src/features/profile/routes.ts）と同じ
import type { Emit } from "../domain/log.ts";
import { type IconFailure, iconFileError, iconPixelsError } from "../domain/icon.ts";

/** アイコンの画像（src/infra/icons.ts） */
type IconSource = {
  /** 確かめた URL の画像。転送は追わず、10MB・3 秒で打ち切る。取れなければ null */
  download(url: string): Promise<Blob | null>;
  size(file: Blob): Promise<{ width: number; height: number } | IconFailure>;
  save(file: Blob, draft: boolean): Promise<{ key: string } | IconFailure>;
  remove(key: string): Promise<boolean>;
};

/** 会員のアイコンのキー（src/infra/db/users.ts） */
type IconOwner = {
  /** 会員がいなければ null */
  swapIcon(userId: string, key: string): Promise<{ previous: string | null } | null>;
};

/**
 * 更新前から登録途中の人は従来どおり登録完了時に取り込む。
 * url は src/domain/icon.ts の iconSourceUrl で確かめたもの。思いがけない失敗（R2・D1 の障害など）もログに出して終える
 * （会員とログイン状態はできているので、登録の完了の画面を出す）
 */
export async function importIcon(
  deps: { icons: IconSource; users: IconOwner },
  userId: string,
  url: string,
  emit: Emit,
) {
  try {
    const key = await prepareIcon(deps.icons, url, false);
    if (key && !(await deps.users.swapIcon(userId, key))) await deps.icons.remove(key);
  } catch {
    emit({ event: "icon.import_failed" });
  }
}

/** 検証済みの配信元から取得し、登録画面で本人だけが見られる一時画像を作る。 */
export async function previewIcon(icons: IconSource, url: string, emit: Emit) {
  try {
    return await prepareIcon(icons, url, true);
  } catch {
    emit({ event: "icon.preview_failed" });
    return null;
  }
}

async function prepareIcon(icons: IconSource, url: string, draft: boolean) {
  const file = await icons.download(url);
  if (!file) return null;
  // 画像はもうメモリにある（10MB まで）ので、そのまま中身の形式を確かめる
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (iconFileError(bytes.length, bytes)) return null;
  const size = await icons.size(file);
  if (typeof size === "string" || iconPixelsError(size.width, size.height)) return null;
  const saved = await icons.save(file, draft);
  return typeof saved === "string" ? null : saved.key;
}
