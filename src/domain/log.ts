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
