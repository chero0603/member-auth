// 開発環境の数字（kit/metrics.mjs）の計算（kit/metrics.ts）。中央値・割合と、PR のコメントから 2 回目の審査に入ったかの判定、
// permissions の規則とフックの数え方、既定ブランチの CI の工程ごとの所要時間の行
import assert from "node:assert/strict";
import { test } from "node:test";
import { ciStepLines, median, ratio, secondReview, settingsCounts } from "../kit/metrics.ts";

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
  assert.equal(secondReview(["## 審査の結果（10 回目）\r\n\r\n- 合格"]), true);
  assert.equal(secondReview([]), false);
});

test("2 回目の審査: 見出しがこの形でない行と、本文の途中の「2 回目」では入ったとしない", () => {
  for (const body of [
    "## 審査の結果（1 回目）\n\n直すのは 2 回目のコミットで行う",
    "メモ\n## 審査の結果（2 回目）",
    "## 2 回目の審査のまとめ",
    "## 審査の結果（2 回目）: 合格",
    "### 審査の結果（2 回目）",
    "## 審査の結果",
  ])
    assert.equal(secondReview([body]), false, body);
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

/** gh run view --json jobs の 1 つの工程（started から seconds 秒かかった） */
const step = (name: string, started: number, seconds: number, conclusion = "success") => ({
  name,
  conclusion,
  startedAt: new Date(started * 1000).toISOString(),
  completedAt: new Date((started + seconds) * 1000).toISOString(),
});
/** 1 回の実行の jobs。ci ジョブの工程は、順に Install・Check・Secrets で、それぞれ seconds の秒数かかった */
const run = (seconds: [number, number, number], extra: unknown[] = []) => {
  const [install, check, secrets] = seconds;
  return [
    { name: "audit", startedAt: "1970-01-01T00:00:00Z", completedAt: "1970-01-01T01:00:00Z", steps: [] },
    {
      name: "ci",
      conclusion: "success",
      startedAt: new Date(0).toISOString(),
      completedAt: new Date((install + check + secrets) * 1000).toISOString(),
      steps: [
        step("Install dependencies", 0, install),
        step("Check code and tests", install, check),
        step("Check secrets", install + check, secrets),
        ...extra,
      ],
    },
  ];
};
const TARGET = 2 * 60 * 1000;

test("CI の工程: ジョブと工程ごとの所要時間の中央値を、工程の順に出す（ほかのジョブは数えない）", () => {
  const lines = ciStepLines([run([20, 70, 5]), run([30, 80, 3]), run([10, 60, 4])], "ci", TARGET);
  assert.deepEqual(lines, [
    "- 既定ブランチの CI の ci ジョブの所要時間（直近の成功 3 回の中央値）: 1 分 35 秒（目標 2 分以内）",
    "  - Install dependencies: 20 秒",
    "  - Check code and tests: 1 分 10 秒",
    "  - Check secrets: 4 秒",
  ]);
});

test("CI の工程: 目標を超えたら、超えた時間と、長い工程を長い順に 3 つまで添える", () => {
  const lines = ciStepLines(
    [run([30, 100, 5], [step("Post", 135, 2)]), run([40, 110, 5], [step("Post", 155, 2)])],
    "ci",
    TARGET,
  );
  assert.deepEqual(lines, [
    "- 既定ブランチの CI の ci ジョブの所要時間（直近の成功 2 回の中央値）: 2 分 25 秒（目標 2 分を 25 秒超えた。長いのは Check code and tests 1 分 45 秒・Install dependencies 35 秒・Check secrets 5 秒）",
    "  - Install dependencies: 35 秒",
    "  - Check code and tests: 1 分 45 秒",
    "  - Check secrets: 5 秒",
    "  - Post: 2 秒",
  ]);
  // 目標ちょうどは超えていない
  assert.match(ciStepLines([run([20, 95, 5])], "ci", TARGET)[0] ?? "", /: 2 分（目標 2 分以内）$/);
});

test("CI の工程: 飛ばした工程と時刻の無い工程は数えず、その回に無かった工程はある回だけの中央値にする", () => {
  const lines = ciStepLines(
    [
      run([20, 60, 4], [step("Retry", 84, 9, "skipped"), { name: "Pending", conclusion: null, startedAt: null }]),
      run([20, 60, 4], [step("Retry", 84, 7)]),
    ],
    "ci",
    TARGET,
  );
  assert.deepEqual(lines.slice(4), ["  - Retry: 7 秒"]);
  // 名前の無い工程は数えない
  const unnamed = { ...step("", 84, 9), name: undefined };
  assert.deepEqual(ciStepLines([run([20, 60, 4], [unnamed])], "ci", TARGET).slice(4), []);
});

test("CI の工程: 成功しなかった実行と、始まりと終わりの時刻（文字列）がそろわない実行は、ジョブの中央値にも工程にも数えない", () => {
  const [audit, ci] = run([20, 60, 4]);
  const others = [
    [audit, { ...ci, conclusion: "failure" }],
    [audit, { ...ci, startedAt: undefined }],
    // 文字列でない時刻（数）は、Date.parse が読めても数えない
    [audit, { ...ci, startedAt: 0 }],
    [audit, { ...ci, completedAt: 84_000 }],
  ];
  for (const other of others) {
    assert.deepEqual(
      ciStepLines([run([20, 95, 5]), other], "ci", TARGET),
      ciStepLines([run([20, 95, 5])], "ci", TARGET),
      JSON.stringify(other[1]),
    );
  }
});

test("CI の工程: 成功した実行が無いか、ジョブが見つからなければ、無いと 1 行で出す", () => {
  const none = ["- 既定ブランチの CI の ci ジョブの所要時間: —（成功した実行が無い）"];
  assert.deepEqual(ciStepLines([], "ci", TARGET), none);
  assert.deepEqual(ciStepLines([run([1, 1, 1])], "check", TARGET), [
    "- 既定ブランチの CI の check ジョブの所要時間: —（成功した実行が無い）",
  ]);
  assert.deepEqual(ciStepLines([null, [{ name: "ci" }]], "ci", TARGET), none, "形の違う値は数えない");
});
