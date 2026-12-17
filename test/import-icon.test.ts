// 新規登録で、LINE・Google の画像をアイコンに取り込む（docs/rules.md「会員登録の流れ」「ユーザーネームとアイコン」）。
// 画像の取得・変換・R2（src/infra/icons.ts）と会員の記録（src/infra/db/users.ts）を差し替える
import { createLogger } from "../src/infra/log.ts";
import assert from "node:assert/strict";
import { type DecisionContext, decision as test } from "./decision.ts";
import type { IconFailure } from "../src/domain/icon.ts";
import { importIcon, previewIcon } from "../src/usecases/import-icon.ts";

const URL_ = "https://profile.line-scdn.net/0hAb";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

type Over = {
  file?: Blob | null;
  size?: { width: number; height: number } | IconFailure;
  saved?: { key: string } | IconFailure;
  /** 会員がいるか（いなければ swapIcon が null） */
  member?: boolean;
  /** 投げる段階 */
  throws?: "download" | "save" | "swap";
};

/** 差し替えた依存と、呼ばれた順の記録 */
function setup(t: DecisionContext, over: Over = {}) {
  const calls: string[] = [];
  const errors = t.mock.fn();
  t.mock.method(console, "error", errors);
  const fail = (step: Over["throws"]) => {
    if (over.throws === step) throw new Error(`${step} の障害`);
  };
  const deps = {
    icons: {
      download: async (url: string) => {
        calls.push(`download ${url}`);
        fail("download");
        return over.file === undefined ? new Blob([PNG]) : over.file;
      },
      size: async (file: Blob) => {
        calls.push(`size ${file.size}`);
        return over.size ?? { width: 640, height: 480 };
      },
      save: async (file: Blob, draft: boolean) => {
        if (draft) calls.push("draft");
        calls.push(`save ${file.size}`);
        fail("save");
        return over.saved ?? { key: "k1" };
      },
      remove: async (key: string) => {
        calls.push(`remove ${key}`);
        return true;
      },
    },
    users: {
      swapIcon: async (userId: string, key: string) => {
        calls.push(`swap ${userId} ${key}`);
        fail("swap");
        return over.member === false ? null : { previous: null };
      },
    },
  };
  return { deps, calls, errors };
}

test("取れた画像を確かめて作り直し、その会員のアイコンにする", async (t) => {
  const { deps, calls, errors } = setup(t);
  await importIcon(deps, "u1", URL_, createLogger("http").emit);
  assert.deepEqual(calls, [`download ${URL_}`, "size 12", "save 12", "swap u1 k1"]);
  assert.equal(errors.mock.callCount(), 0);
});

test("縦横がちょうど上限の画像は取り込む", async (t) => {
  const { deps, calls } = setup(t, { size: { width: 12000, height: 8333 } });
  await importIcon(deps, "u1", URL_, createLogger("http").emit);
  assert.ok(calls.includes("swap u1 k1"));
});

const skipped: [string, Over, string[]][] = [
  ["画像を取れない", { file: null }, [`download ${URL_}`]],
  ["画像でない（SVG）", { file: new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"]) }, [`download ${URL_}`]],
  ["空の応答", { file: new Blob([]) }, [`download ${URL_}`]],
  ["Images が壊れた画像と断る", { size: "broken" }, [`download ${URL_}`, "size 12"]],
  ["Images が使えない", { size: "unavailable" }, [`download ${URL_}`, "size 12"]],
  ["横が大きすぎる", { size: { width: 12001, height: 10 } }, [`download ${URL_}`, "size 12"]],
  ["縦×横が大きすぎる", { size: { width: 10001, height: 10000 } }, [`download ${URL_}`, "size 12"]],
  ["変換できない", { saved: "unavailable" }, [`download ${URL_}`, "size 12", "save 12"]],
];
for (const [name, over, expected] of skipped) {
  test(`取り込めないときは、アイコンを変えずに終える（${name}）`, async (t) => {
    const { deps, calls, errors } = setup(t, over);
    await importIcon(deps, "u1", URL_, createLogger("http").emit);
    assert.deepEqual(calls, expected);
    assert.equal(errors.mock.callCount(), 0, "障害ではないので、ログに出さない");
  });
}

test("取り込むあいだに会員がいなくなったら、置いた画像を消す", async (t) => {
  const { deps, calls } = setup(t, { member: false });
  await importIcon(deps, "u1", URL_, createLogger("http").emit);
  assert.deepEqual(calls.slice(-2), ["swap u1 k1", "remove k1"]);
});

for (const step of ["download", "save", "swap"] as const) {
  test(`思いがけない失敗（${step}）は、ログに出して終える（登録の完了を止めない）`, async (t) => {
    const { deps, calls, errors } = setup(t, { throws: step });
    await importIcon(deps, "u1", URL_, createLogger("http").emit);
    assert.ok(!calls.some((c) => c.startsWith("remove")));
    assert.equal(errors.mock.callCount(), 1);
    assert.ok(String(errors.mock.calls[0]?.arguments[0]).includes("icon.import_failed"));
  });
}

test("登録前は非公開の保存だけを行い、画像のキーを返す", async (t) => {
  const { deps, calls } = setup(t);
  assert.equal(await previewIcon(deps.icons, URL_, createLogger("http").emit), "k1");
  assert.deepEqual(calls, [`download ${URL_}`, "size 12", "draft", "save 12"]);
});
test("一時保存の障害でも登録を続けられる", async (t) => {
  const { deps, errors } = setup(t, { throws: "save" });
  assert.equal(await previewIcon(deps.icons, URL_, createLogger("http").emit), null);
  assert.equal(errors.mock.callCount(), 1);
  assert.ok(String(errors.mock.calls[0]?.arguments[0]).includes("icon.preview_failed"));
});
test("画像を変換できないときは一時画像なしとする", async (t) => {
  const { deps } = setup(t, { saved: "broken" });
  assert.equal(await previewIcon(deps.icons, URL_, createLogger("http").emit), null);
});
