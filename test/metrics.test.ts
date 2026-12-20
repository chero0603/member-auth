// 開発環境の数字（kit/metrics.mjs）の計算（kit/metrics.ts）。中央値・割合と、PR のコメントから 2 回目の審査に入ったかの判定、
// permissions の規則とフックの数え方、生き残った変異の行、既定ブランチの CI の工程ごとの所要時間の行
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ciStepLines,
  fileSurvivors,
  median,
  mutationLines,
  ratio,
  secondReview,
  settingsCounts,
} from "../kit/metrics.ts";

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
  const { lines } = mutationLines(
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
  const { lines: none } = mutationLines(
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
  const { lines } = mutationLines(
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

test("生き残った変異: 理由を記録したものを除いて数え、もう当たらない古い記録を知らせる", () => {
  const entry = { file: "src/a.ts", code: "a();", nth: "1/1", at: 1, change: "a() → b()", reason: "同じ" };
  const gone = { ...entry, code: "old();", change: "old() → b()" };
  const { lines, left } = mutationLines(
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
  assert.deepEqual(left, ["src/a.ts:2:1 c() → d()"], "起票するのは、記録に無いものだけ");
  // 対象のファイルがすべて無くなったときも、残った記録を知らせる
  const { lines: none } = mutationLines(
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
  const nothing = { lines: [], left: [] };
  assert.deepEqual(mutationLines([], mutation, [], ["src/a.ts"], never, never, never), nothing);
  assert.deepEqual(mutationLines(["--mutation"], undefined, [], ["src/a.ts"], never, never, never), nothing);
  assert.deepEqual(mutationLines(["--mutation"], mutation, [], ["docs/a.md"], never, never, never), nothing);
});

test("2 回目の審査: 2 桁の回も、空白の無い書き方も読む", () => {
  assert.equal(secondReview(["## 審査の結果（10 回目）"]), true);
  assert.equal(secondReview(["## 審査の結果（2回目）"]), true);
});

const LEFT = ["src/a.ts:2:1 c() → d()", "src/b.ts:10:3 true → false"];
const TITLE = "全体の計測で見つけた、テストが見逃す変更を片づける";

/** 見逃し left を起票し、返した行と、呼んだコマンド（引数と標準入力）を返す。open は開いている Issue */
function file(left: string[], open: { number: number; title: string }[]) {
  const calls: { command: string; input: string | undefined }[] = [];
  const line = fileSurvivors(left, (command, args, input) => {
    calls.push({ command: [command, ...args].join(" "), input });
    if (args[1] === "list") return JSON.stringify(open);
    return args[1] === "create" ? "https://github.com/o/r/issues/12\n" : "";
  });
  return { line, calls };
}
const LIST = "gh issue list --state open --limit 1000 --json number,title";

test("見逃しの起票: 理由を記録していない見逃しがあれば、場所の一覧を入れた Issue を作り、Backlog に置く", () => {
  const { line, calls } = file(LEFT, [{ number: 1, title: `${TITLE}（前の回）` }]);
  assert.equal(line, "- 見逃しの Issue を作って Backlog に置いた: https://github.com/o/r/issues/12");
  assert.deepEqual(
    calls.map((c) => c.command),
    [LIST, `gh issue create --type Task --title ${TITLE} --body-file -`, "node kit/project-status.mjs 12 Backlog"],
  );
  // Issue のテンプレート（Task）の見出しで、背景に一覧、完了条件にテストか記録、範囲外と確認方法も書く
  const body = [
    "### 背景",
    "",
    "対象の全体に変異を当てたところ（`node kit/metrics.mjs --mutation`）、テストが気づかない変更があった。人に聞かずに自動で起票した。着手するかは人が決める。",
    "",
    "理由を記録していない見逃し 2 件:",
    "",
    "````",
    "src/a.ts:2:1 c() → d()",
    "src/b.ts:10:3 true → false",
    "````",
    "",
    "### 完了条件",
    "",
    "- [ ] 上の 1 件ずつについて、テストを足すか、振る舞いが変わらない理由を `kit.mutants.json` に記録する",
    "  - 確かめ: `node kit/metrics.mjs --mutation` で、生き残った変異が 0",
    "- [ ] 本物の不具合が見つかったら、この Issue では直さず起票する",
    "",
    "### 範囲外",
    "",
    "- 変異の対象を広げること",
    "",
    "### 確認方法",
    "",
    "- 上の計測の出力",
  ].join("\n");
  assert.equal(calls[1]?.input, body);
});

test("見逃しの起票: 見逃しが無ければ、何も呼ばず、作らない", () => {
  assert.deepEqual(file([], [{ number: 7, title: TITLE }]), { line: null, calls: [] });
});

test("見逃しの起票: 同じ題名の開いている Issue があれば、新しく作らず、一覧をコメントで足す", () => {
  const { line, calls } = file(LEFT, [
    { number: 3, title: "別の Issue" },
    { number: 7, title: TITLE },
  ]);
  assert.equal(line, "- 見逃しを、開いている Issue に足した: #7");
  assert.deepEqual(
    calls.map((c) => c.command),
    [LIST, "gh issue comment 7 --body-file -"],
  );
  assert.equal(
    calls[1]?.input,
    `全体の計測で、また見つかった。\n\n理由を記録していない見逃し 2 件:\n\n\`\`\`\`\n${LEFT.join("\n")}\n\`\`\`\``,
  );
});

test("見逃しの起票: 200 件を超えた分は、数だけを書く", () => {
  const body = (n: number) =>
    file(
      Array.from({ length: n }, (_, i) => `src/a.ts:${i + 1}:1 a → b`),
      [],
    ).calls[1]?.input ?? "";
  assert.ok(body(200).includes("src/a.ts:200:1 a → b\n````"));
  assert.ok(body(201).includes("見逃し 201 件:") && body(201).includes("src/a.ts:200:1 a → b\nほか 1 件（"));
  assert.ok(!body(201).includes("src/a.ts:201:1"));
});

test("見逃しの起票: 1 件が長ければ 250 字までにし、200 件でも GitHub の本文の上限に収める", () => {
  const long = "x".repeat(300);
  const body = file(Array<string>(200).fill(long), []).calls[1]?.input ?? "";
  assert.ok(body.includes(`\n${"x".repeat(250)}\n`) && !body.includes("x".repeat(251)));
  assert.ok(body.length < 65_536);
});

test("見逃しの起票: Issue を作った後に Backlog に置けなければ、作った Issue と置き直すコマンドを添えて失敗にする", () => {
  const run = (_command: string, args: string[]) => {
    if (args[1] === "list") return "[]";
    if (args[1] === "create") return "https://github.com/o/r/issues/12\n";
    throw new Error("Project に届かない");
  };
  assert.throws(
    () => fileSurvivors(LEFT, run),
    (e: unknown) =>
      e instanceof Error &&
      e.message ===
        "https://github.com/o/r/issues/12 は作ったが、Backlog に置けなかった（node kit/project-status.mjs 12 Backlog で置く）: Project に届かない",
  );
});

test("見逃しの起票: gh が失敗したら、例外にする（呼び出し側が一覧を出す）", () => {
  const fail = () => {
    throw new Error("gh の失敗");
  };
  assert.throws(() => fileSurvivors(LEFT, fail), /gh の失敗/);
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
