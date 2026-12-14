// 開発環境の数字（kit/metrics.mjs）の計算（kit/metrics.ts）。中央値・割合と、PR のコメントから 2 回目の審査に入ったかの判定、
// permissions の規則とフックの数え方、生き残った変異の行
import assert from "node:assert/strict";
import { test } from "node:test";
import { median, MUTATION_LINE, mutationLines, ratio, secondReview, settingsCounts } from "../kit/metrics.ts";

test("中央値: 数が奇数なら真ん中の値、偶数なら真ん中の 2 つの平均。並んでいない値でもよく、渡した配列は並べ替えない", () => {
  const values = [30, 10, 20];
  assert.equal(median(values), 20);
  assert.deepEqual(values, [30, 10, 20]);
  assert.equal(median([40, 10, 30, 20]), 25);
  assert.equal(median([7]), 7);
});

test("中央値: 値が無ければ null（0 と取り違えない）", () => {
  assert.equal(median([]), null);
});

test("割合: 分子 / 分母。分母が 0 なら null（0% と取り違えない）", () => {
  assert.equal(ratio(1, 4), 0.25);
  assert.equal(ratio(0, 3), 0);
  assert.equal(ratio(3, 3), 1);
  assert.equal(ratio(0, 0), null);
});

test("2 回目の審査: /pr-merge が書く「審査の結果（<回> 回目）」の見出しが 2 回目以上なら、入った", () => {
  assert.equal(secondReview(["## 審査の結果（1 回目）\n\n- 止める指摘 2", "## 審査の結果（2 回目）\n\n- 合格"]), true);
  assert.equal(secondReview(["## 審査の結果（1 回目）\n\n- 合格"]), false);
  assert.equal(secondReview(["## 審査の結果（3 回目。c03bc65 → d058113）: 合格"]), true);
  assert.equal(secondReview([]), false);
});

test("2 回目の審査: 以前の書き方（「2 回目の審査のまとめ」「エージェントレビュー 2 回目」）も数える", () => {
  assert.equal(secondReview(["## 2 回目の審査のまとめ（SHA 37a599d）"]), true);
  assert.equal(secondReview(["## エージェントレビュー（2 回目、323dbd4）"]), true);
  assert.equal(secondReview(["2 回目の審査（f6b3d47）でも止める指摘が 1 件残ったため、止まります。"]), true);
});

test("2 回目の審査: 審査の見出しでない行の「2 回目」や、本文の途中の「2 回目」では入ったとしない", () => {
  assert.equal(secondReview(["## 審査の結果（1 回目）\n\n直すのは 2 回目のコミットで行う"]), false);
  assert.equal(secondReview(["人の操作: 2 回目の準備を変えた"]), false);
  assert.equal(secondReview(["## 審査の結果\n\n- 合格"]), false);
});

test("permissions の規則は allow・ask・deny ごとに、フックはイベントをまたいだコマンドの数で数える", () => {
  const settings = {
    permissions: { allow: ["Bash(a)", "Bash(b)"], ask: ["Edit(/x)"], deny: ["Read(/y)", "Bash(c)", "Bash(d)"] },
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "a" }] }],
      PostToolUse: [
        { matcher: "Edit", hooks: [{ type: "command", command: "b" }] },
        { matcher: "Write", hooks: [{ type: "command", command: "c" }] },
      ],
      Stop: [
        {
          hooks: [
            { type: "command", command: "d" },
            { type: "command", command: "e" },
          ],
        },
      ],
    },
  };
  assert.deepEqual(settingsCounts(settings), { allow: 2, ask: 1, deny: 3, hooks: 5 });
});

test("permissions やフックが無い・形が違う設定は、その部分を 0 と数える（止めない）", () => {
  assert.deepEqual(settingsCounts({}), { allow: 0, ask: 0, deny: 0, hooks: 0 });
  assert.deepEqual(settingsCounts({ permissions: { allow: "Bash(a)" }, hooks: { Stop: {} } }), {
    allow: 0,
    ask: 0,
    deny: 0,
    hooks: 0,
  });
  assert.deepEqual(settingsCounts(null), { allow: 0, ask: 0, deny: 0, hooks: 0 });
});

const mutation = { paths: ["src/"], extensions: [".ts"], command: "mutate" };

test("生き残った変異: 対象の全体に当てた出力の行を数え、ファイルの数とかかった時間を添える", () => {
  const times = [100, 100 + 25 * 60 + 10];
  const lines = mutationLines(
    ["--mutation"],
    mutation,
    [],
    ["src/a.ts", "docs/a.md", "src/b.ts"],
    (file) => (file === "src/a.ts" ? "1\n2\n3" : "1"),
    (given, ranges) => {
      assert.equal(given, mutation);
      assert.deepEqual(ranges, ["src/a.ts:1-3", "src/b.ts:1-1"]);
      return "src/a.ts:1:1 a → b\n  \nsrc/b.ts:2:1 c → d\nsrc/b.ts:3:1 e → f: g\n";
    },
    () => times.shift() ?? assert.fail("時刻は始めと終わりにだけ見る"),
  );
  assert.deepEqual(lines, [
    "- 対象の全体（2 ファイル）で生き残った変異: 3（多いのは src/b.ts 2・src/a.ts 1。ほかに、理由を記録して残したもの 0。25 分）",
  ]);
  const none = mutationLines(
    ["--mutation"],
    mutation,
    [],
    ["src/a.ts"],
    () => "",
    () => "",
    () => 0,
  );
  assert.match(none.join(), /: 0（ほかに、理由を記録して残したもの 0。0 分）$/, "生き残りが無ければ 0 と出す");
});

test("生き残った変異: 多いファイルは、多い順に 3 つまで添える", () => {
  const left = { "src/a.ts": 1, "src/b.ts": 4, "src/c.ts": 2, "src/d.ts": 3 };
  const output = Object.entries(left).flatMap(([file, count]) =>
    Array.from({ length: count }, () => `${file}:1:1 x → y`),
  );
  const lines = mutationLines(
    ["--mutation"],
    mutation,
    [],
    Object.keys(left),
    () => "",
    () => output.join("\n"),
    () => 0,
  );
  assert.match(
    lines.join(),
    /: 10（多いのは src\/b\.ts 4・src\/d\.ts 3・src\/c\.ts 2。ほかに、理由を記録して残したもの 0。0 分）$/,
  );
});

test("生き残った変異: 理由を記録したものを除いて数え、もう当たらない古い記録を知らせる。振り返りの記録は、この行で全体を数えたと分かる", () => {
  const entry = { file: "src/a.ts", code: "a();", nth: "1/1", at: 1, change: "a() → b()", reason: "同じ" };
  const gone = { ...entry, code: "old();", change: "old() → b()" };
  const lines = mutationLines(
    ["--mutation"],
    mutation,
    [entry, gone],
    ["src/a.ts"],
    () => "a();\nc();",
    () => "src/a.ts:1:1 a() → b()\nsrc/a.ts:2:1 c() → d()",
    () => 0,
  );
  assert.deepEqual(lines, [
    "- 対象の全体（1 ファイル）で生き残った変異: 1（多いのは src/a.ts 1。ほかに、理由を記録して残したもの 1。0 分）",
    "- もう当たらない記録（kit.mutants.json から消す）: src/a.ts の「old();」の old() → b()",
  ]);
  assert.match(lines.join("\n"), MUTATION_LINE);
  // 対象のファイルがすべて無くなったときも、残った記録を知らせる
  const none = mutationLines(
    ["--mutation"],
    mutation,
    [gone],
    ["docs/x.md"],
    () => "",
    () => assert.fail("当てない"),
    () => 0,
  );
  assert.deepEqual(none, lines.slice(1));
});

test("生き残った変異: --mutation を付けないとき、mutation を書いていないプロジェクト、対象のファイルが無いときは、変異を当てず、行も出さない", () => {
  const never = () => assert.fail("当てない");
  assert.deepEqual(mutationLines([], mutation, [], ["src/a.ts"], never, never, never), []);
  assert.deepEqual(mutationLines(["--mutation"], undefined, [], ["src/a.ts"], never, never, never), []);
  assert.deepEqual(mutationLines(["--mutation"], mutation, [], ["docs/a.md"], never, never, never), []);
});

test("2 回目の審査: 2 桁の回も、空白の無い書き方も読む", () => {
  assert.equal(secondReview(["## 審査の結果（10 回目）"]), true);
  assert.equal(secondReview(["## 審査の結果（2回目）"]), true);
});
