export type LogEvent =
  | { event: "account.delete_failed"; upstream_status: number }
  | { event: "http.failed"; http_status: number }
  | {
      event:
        | "config.invalid"
        | "cleanup.failed"
        | "notification.retry"
        | "notification.dispatch_failed"
        | "notification.enqueue_failed"
        | "notification.send_failed"
        | "code.send_failed"
        | "metrics.write_failed"
        | "audit.write_failed"
        | "signup.finish_failed"
        | "signup.complete_failed"
        | "icon.read_failed"
        | "icon.convert_failed"
        | "icon.download_failed"
        | "icon.import_failed"
        | "icon.preview_failed"
        | "icon.publish_failed"
        | "icon.draft_delete_failed";
    };

export type Emit = (event: LogEvent) => void;

/** 記録してよいイベントと、障害を追うときの処理名。ここに無いイベントは出力しない */
export const logOperations = {
  "account.delete_failed": "account.delete",
  "http.failed": "unknown",
  "config.invalid": "config.load",
  "cleanup.failed": "cleanup",
  "notification.retry": "notification.send",
  "notification.dispatch_failed": "notification.dispatch",
  "notification.enqueue_failed": "notification.enqueue",
  "notification.send_failed": "notification.send",
  "code.send_failed": "code.send",
  "metrics.write_failed": "metrics.write",
  "audit.write_failed": "audit.write",
  "signup.finish_failed": "signup.finish",
  "signup.complete_failed": "signup.complete",
  "icon.read_failed": "icon.read",
  "icon.convert_failed": "icon.convert",
  "icon.download_failed": "icon.download",
  "icon.import_failed": "icon.import",
  "icon.preview_failed": "icon.preview",
  "icon.publish_failed": "icon.publish",
  "icon.draft_delete_failed": "icon.draft_delete",
} satisfies Record<LogEvent["event"], string>;

export const isLogEvent = (event: string): event is LogEvent["event"] => Object.hasOwn(logOperations, event);

/** HTTP の状態コードとして正しい値だけを残す（それ以外は記録しない） */
export const httpStatus = (value: number) =>
  Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;

/** 公開画像の復旧キーは、アイコンの保存名の形（43 文字の URL 安全な文字）のときだけ残す */
export const iconKey = (key: string) => (/^[a-zA-Z0-9_-]{43}$/.test(key) ? key : undefined);
