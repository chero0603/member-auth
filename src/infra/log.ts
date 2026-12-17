import type { Emit, LogEvent } from "../domain/log.ts";

const operations = {
  "account.delete_failed": "account.delete",
  "http.failed": "unknown",
  "config.invalid": "config.load",
  "cleanup.failed": "cleanup",
  "notification.retry": "notification.send",
  "notification.dispatch_failed": "notification.dispatch",
  "notification.enqueue_failed": "notification.enqueue",
  "notification.send_failed": "notification.send",
  "code.send_failed": "code.send",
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

type Phase = "http" | "cron" | "background";
type Write = (line: string) => void;
type Logger = {
  emit: Emit;
  publicDeleteFailed: (key: string) => void;
  background: () => Logger;
  finish: (status?: number) => void;
};

function status(value: number) {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
}

function safely(action: () => void) {
  try {
    action();
  } catch {
    // 診断の障害を業務処理へ伝えず、再帰的にも記録しない。
  }
}

export function createLogger(
  phase: Phase,
  write: Write = (line) => console.error(line),
  clock = () => new Date(),
  id = () => crypto.randomUUID(),
): Logger {
  let operationId: string | undefined;
  safely(() => {
    operationId = id();
  });
  function scope(current: Phase): Logger {
    const seen = new Set<string>();
    let publicDeleteFailed = false;
    let suppressed = 0;
    function output(event: string, operation: string, fields: object) {
      if (!operationId) return;
      const base = {
        schema_version: 1,
        timestamp: clock().toISOString(),
        operation_id: operationId,
        severity: "ERROR",
      };
      const line = JSON.stringify({ ...base, service: "member-auth", phase: current, event, operation, ...fields });
      write(new TextEncoder().encode(line).length <= 1024 ? line : JSON.stringify({ ...base, event: "log.oversize" }));
    }
    const emit: Emit = (input) =>
      safely(() => {
        const { event } = input;
        if (typeof event !== "string" || !Object.hasOwn(operations, event)) return;
        if (seen.has(event) || seen.size >= 4) {
          suppressed = Math.min(65535, suppressed + 1);
          return;
        }
        seen.add(event);
        if (input.event === "account.delete_failed") {
          output(event, operations[event], { reason: "upstream", upstream_status: status(input.upstream_status) });
        } else if (input.event === "http.failed") {
          output(event, operations[event], { reason: "unexpected", http_status: status(input.http_status) });
        } else output(event, operations[event], { reason: "unexpected" });
      });
    return {
      emit,
      background: () => scope("background"),
      publicDeleteFailed: (key) => {
        publicDeleteFailed = true;
        safely(() =>
          output("icon.delete_failed", "icon.delete", {
            icon_key: typeof key === "string" && /^[a-zA-Z0-9_-]{43}$/.test(key) ? key : undefined,
          }),
        );
      },
      finish: (code) => {
        if (
          code !== undefined &&
          code >= 500 &&
          !(code === 503 && (publicDeleteFailed || seen.has("icon.read_failed") || seen.has("icon.convert_failed"))) &&
          !seen.has("http.failed")
        )
          emit({ event: "http.failed", http_status: code });
        if (suppressed) safely(() => output("log.summary", "unknown", { suppressed }));
        suppressed = 0;
      },
    };
  }
  return scope(phase);
}

export type { Logger };
