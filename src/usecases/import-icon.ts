// 新規登録で、LINE・Google の画像をアイコンに取り込む（docs/rules.md「ユーザーネームとアイコン」）。
// 取れない・画像でない・変換できないときは、何もせずに終える（新規登録は終わっている）。大きさ・形式の扱いは、
// 自分で登録したとき（src/features/profile/routes.ts）と同じ
import { type IconFailure, iconFileError, iconPixelsError } from "../domain/icon.ts";

/** アイコンの画像（src/infra/icons.ts） */
type IconSource = {
  /** 確かめた URL の画像。転送は追わず、10MB・3 秒で打ち切る。取れなければ null */
  download(url: string): Promise<Blob | null>;
  size(file: Blob): Promise<{ width: number; height: number } | IconFailure>;
  save(file: Blob): Promise<{ key: string } | IconFailure>;
  remove(key: string): Promise<boolean>;
};

/** 会員のアイコンのキー（src/infra/db/users.ts） */
type IconOwner = {
  /** 会員がいなければ null */
  swapIcon(userId: string, key: string): Promise<{ previous: string | null } | null>;
};

/**
 * url は src/domain/icon.ts の iconSourceUrl で確かめたもの。思いがけない失敗（R2・D1 の障害など）もログに出して終える
 * （会員とログイン状態はできているので、登録の完了の画面を出す）
 */
export async function importIcon(deps: { icons: IconSource; users: IconOwner }, userId: string, url: string) {
  try {
    await tryImport(deps, userId, url);
  } catch (e) {
    console.error("LINE・Google の画像をアイコンに取り込めませんでした", e);
  }
}

async function tryImport(deps: { icons: IconSource; users: IconOwner }, userId: string, url: string) {
  const file = await deps.icons.download(url);
  if (!file) return;
  // 画像はもうメモリにある（10MB まで）ので、そのまま中身の形式を確かめる
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (iconFileError(bytes.length, bytes)) return;
  const size = await deps.icons.size(file);
  if (typeof size === "string" || iconPixelsError(size.width, size.height)) return;
  const saved = await deps.icons.save(file);
  if (typeof saved === "string") return;
  // 登録したばかりの会員なので、前のアイコンは無い。取り込むあいだに退会していたら、置いた画像を残さない
  if (!(await deps.users.swapIcon(userId, saved.key))) await deps.icons.remove(saved.key);
}
