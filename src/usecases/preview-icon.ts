// 新規登録で、LINE・Google の画像をアイコンの初めの値にする（docs/rules.md「ユーザーネームとアイコン」）。
// 取れない・画像でない・変換できないときは、画像なしで登録を続ける。大きさ・形式の扱いは、
// 自分で登録したとき（src/features/profile/routes.ts）と同じ
import type { Emit } from "../domain/log.ts";
import { type IconFailure, iconFileError, iconPixelsError } from "../domain/icon.ts";

/** アイコンの画像（src/infra/icons.ts） */
type IconSource = {
  /** 確かめた URL の画像。転送は追わず、10MB・3 秒で打ち切る。取れなければ null */
  download(url: string): Promise<Blob | null>;
  size(file: Blob): Promise<{ width: number; height: number } | IconFailure>;
  save(file: Blob, draft: boolean): Promise<{ key: string } | IconFailure>;
};

/**
 * 登録画面で本人だけが見られる一時画像を作り、そのキーを返す。作れなければ null。
 * url は src/domain/icon.ts の iconSourceUrl で確かめたもの。思いがけない失敗（R2 の障害など）もログに出して終える
 */
export async function previewIcon(icons: IconSource, url: string, emit: Emit) {
  try {
    const file = await icons.download(url);
    if (!file) return null;
    // 画像はもうメモリにある（10MB まで）ので、そのまま中身の形式を確かめる
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (iconFileError(bytes.length, bytes)) return null;
    const size = await icons.size(file);
    if (typeof size === "string" || iconPixelsError(size.width, size.height)) return null;
    const saved = await icons.save(file, true);
    return typeof saved === "string" ? null : saved.key;
  } catch {
    emit({ event: "icon.preview_failed" });
    return null;
  }
}
