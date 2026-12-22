// 新規登録で、LINE・Google の画像をアイコンの初めの値にする（docs/rules.md「会員登録の流れ」「ユーザーネームとアイコン」）。
// 画像の取得・変換・R2（src/infra/icons.ts）を差し替える
import { createLogger } from "../src/infra/log.ts";
import assert from "node:assert/strict";
import { type DecisionContext, decision as test } from "./decision.ts";
import type { IconFailure } from "../src/domain/icon.ts";
import { previewIcon } from "../src/usecases/preview-icon.ts";

const URL_ = "https://profile.line-scdn.net/0hAb";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

type Over = {
  file?: Blob | null;
  size?: { width: number; height: number } | IconFailure;
  saved?: { key: string } | IconFailure;
  /** 投げる段階 */
  throws?: "download" | "save";
};

/** 差し替えた依存と、呼ばれた順の記録 */
function setup(t: DecisionContext, over: Over = {}) {
  const calls: string[] = [];
  const errors = t.mock.fn();
  t.mock.method(console, "error", errors);
  const fail = (step: Over["throws"]) => {
    if (over.throws === step) throw new Error(`${step} の障害`);
  };
  const icons = {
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
  };
  return { icons, calls, errors };
}

test("取れた画像を確かめて作り直し、非公開の一時画像として置いて、そのキーを返す", async (t) => {
  const { icons, calls, errors } = setup(t);
  assert.equal(await previewIcon(icons, URL_, createLogger("http").emit), "k1");
  assert.deepEqual(calls, [`download ${URL_}`, "size 12", "draft", "save 12"]);
  assert.equal(errors.mock.callCount(), 0);
});

test("縦横がちょうど上限の画像は取り込む", async (t) => {
  const { icons } = setup(t, { size: { width: 12000, height: 8333 } });
  assert.equal(await previewIcon(icons, URL_, createLogger("http").emit), "k1");
});

const skipped: [string, Over, string[]][] = [
  ["画像を取れない", { file: null }, [`download ${URL_}`]],
  ["画像でない（SVG）", { file: new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"]) }, [`download ${URL_}`]],
  ["空の応答", { file: new Blob([]) }, [`download ${URL_}`]],
  ["Images が壊れた画像と断る", { size: "broken" }, [`download ${URL_}`, "size 12"]],
  ["Images が使えない", { size: "unavailable" }, [`download ${URL_}`, "size 12"]],
  ["横が大きすぎる", { size: { width: 12001, height: 10 } }, [`download ${URL_}`, "size 12"]],
  ["縦×横が大きすぎる", { size: { width: 10001, height: 10000 } }, [`download ${URL_}`, "size 12"]],
  ["変換できない", { saved: "unavailable" }, [`download ${URL_}`, "size 12", "draft", "save 12"]],
];
for (const [name, over, expected] of skipped) {
  test(`取り込めないときは、一時画像なしで終える（${name}）`, async (t) => {
    const { icons, calls, errors } = setup(t, over);
    assert.equal(await previewIcon(icons, URL_, createLogger("http").emit), null);
    assert.deepEqual(calls, expected);
    assert.equal(errors.mock.callCount(), 0, "障害ではないので、ログに出さない");
  });
}

for (const step of ["download", "save"] as const) {
  test(`思いがけない失敗（${step}）は、ログに出して終える（登録を止めない）`, async (t) => {
    const { icons, errors } = setup(t, { throws: step });
    assert.equal(await previewIcon(icons, URL_, createLogger("http").emit), null);
    assert.equal(errors.mock.callCount(), 1);
    assert.ok(String(errors.mock.calls[0]?.arguments[0]).includes("icon.preview_failed"));
  });
}
