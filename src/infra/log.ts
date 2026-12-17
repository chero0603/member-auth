import { type Emit, httpStatus, iconKey, isLogEvent, logOperations } from "../domain/log.ts";

type Phase = "http" | "cron" | "background";
type Write = (line: string) => void;
type Logger = {
  emit: Emit;
  publicDeleteFailed: (key: string) => void;
  background: () => Logger;
  finish: (status?: number) => void;
};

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
        if (!isLogEvent(event)) return;
        if (seen.has(event) || seen.size >= 4) {
          suppressed = Math.min(65535, suppressed + 1);
          return;
        }
        seen.add(event);
        if (input.event === "account.delete_failed") {
          output(event, logOperations[event], {
            reason: "upstream",
            upstream_status: httpStatus(input.upstream_status),
          });
        } else if (input.event === "http.failed") {
          output(event, logOperations[event], { reason: "unexpected", http_status: httpStatus(input.http_status) });
        } else output(event, logOperations[event], { reason: "unexpected" });
      });
    return {
      emit,
      background: () => scope("background"),
      publicDeleteFailed: (key) => {
        publicDeleteFailed = true;
        safely(() =>
          output("icon.delete_failed", "icon.delete", {
            icon_key: iconKey(key),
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
