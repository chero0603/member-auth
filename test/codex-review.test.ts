// 正しさの審査を Codex で行うスクリプト（scripts/codex-review.mjs）。Codex は bwrap の中で動かし、見せるのは作業ツリー（読み取り
// だけ）・審査に渡すファイル・~/.codex・OS の共通の場所だけ。Codex か bwrap が無いか使えないときは、Codex を動かさずに
// /code-review に戻す（終了コード 3）。本物の Codex は動かさず、一時的なディレクトリの HOME に置いた偽の codex で確かめる。
// bwrap の中の振る舞いは、bwrap が使える環境（Linux）でだけ確かめられる。使えない環境（Mac・Windows、bwrap の無い Linux）では、
// 偽の codex が動かずに /code-review に戻ることを確かめる
import assert from "node:assert/strict";
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// process は Workers の型で any になっているので、使う形を確かめて受け取る（test/ua.test.ts と同じ）
const { env, execPath } = z
  .object({
    env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null),
    execPath: z.string(),
  })
  .parse(globalThis.process);

const SCRIPT = fileURLToPath(new URL("../scripts/codex-review.mjs", import.meta.url));

type Place = {
  /** 偽の HOME（~/.codex/bin に偽の codex を置く） */
  home: string;
  /** 審査する作業ツリー（git の管理場所は外の gitDir。git の worktree と同じ形） */
  worktree: string;
  gitDir: string;
  /** 審査に渡すファイル（kit/review-input.mjs と同じく、git の管理場所の agent-review/ に置く） */
  review: string;
  /** 作業ツリーの外のダミー */
  outside: string;
  /** 偽の codex か偽の bwrap が、bwrap の外で動いたときにだけできるファイル（作業ツリーの外） */
  marker: string;
  /** 偽の bwrap などを置くディレクトリ */
  bin: string;
};

const withPlace = (fn: (p: Place) => void) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-review-")));
  try {
    const home = join(root, "home");
    const worktree = join(root, "wt");
    const gitDir = join(root, "gitdir");
    const bin = join(root, "bin");
    const outsideDir = join(root, "outside");
    for (const dir of [join(home, ".codex", "bin"), worktree, bin, outsideDir]) mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", "--separate-git-dir", gitDir, worktree]);
    writeFileSync(join(worktree, "README.md"), "作業ツリーのファイル\n");
    // 直下に残った秘密の値のファイル（以前の置き場所）。中身はダミー
    writeFileSync(join(worktree, ".dev.vars"), "SECRET=直下に残った秘密のダミー\n");
    mkdirSync(join(gitDir, "agent-review"));
    const review = join(gitDir, "agent-review", "pr-1.diff");
    writeFileSync(review, "審査に渡すダミーの差分\n");
    const outside = join(outsideDir, "dummy.txt");
    writeFileSync(outside, "作業ツリーの外のダミー\n");
    fn({ home, worktree, gitDir, review, outside, marker: join(outsideDir, "ran"), bin });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** path に実行できるシェルのスクリプトを書く */
const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

/**
 * 偽の codex。`codex login status` には login を返し、`codex exec …` では、まず bwrap の外で動いたかの印を外に書こうとして
 * から body を実行する
 */
const fakeCodex = (p: Place, body: string, login = "echo 'Logged in using ChatGPT' >&2") =>
  script(
    join(p.home, ".codex", "bin", "codex"),
    `if [ "$1" = login ]; then ${login}; exit $?; fi\ntouch '${p.marker}' 2>/dev/null\n${body}`,
  );

/** スクリプトを、偽の HOME と PATH で、作業ツリーを今のディレクトリにして動かす */
const review = (p: Place, path: string, files = [p.review]) =>
  spawnSync(execPath, [SCRIPT, ...files], {
    cwd: p.worktree,
    encoding: "utf8",
    env: {
      HOME: p.home,
      PATH: path,
      DUMMY_PARENT: "親の環境変数のダミー",
      ...(env["SystemRoot"] ? { SystemRoot: env["SystemRoot"] } : {}),
    },
  });

/** 偽の codex を先にし、本物の bwrap を探せる PATH */
const withRealBwrap = (p: Place) => `${join(p.home, ".codex", "bin")}${delimiter}${env["PATH"] ?? ""}`;

/** /code-review に戻ったこと（終了コード 3、理由、偽の codex が bwrap の外で動いていない） */
const fellBack = (p: Place, r: SpawnSyncReturns<string>, reason: RegExp) => {
  assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /\/code-review/);
  assert.match(r.stdout, reason);
  assert.ok(!existsSync(p.marker), "Codex を bwrap の外で動かしていない");
};

/** bwrap が使えないときに戻す理由 */
const NO_BWRAP = /bwrap/;

/**
 * bwrap の中で偽の codex が動いたなら check で確かめる。bwrap が使えない環境なら、Codex を動かさずに戻したことを確かめる
 */
const inBwrap = (p: Place, r: SpawnSyncReturns<string>, check: () => void) => {
  if (r.status === 3 && NO_BWRAP.test(r.stdout)) {
    fellBack(p, r, NO_BWRAP);
    return;
  }
  assert.ok(!existsSync(p.marker), "Codex を bwrap の外で動かしていない");
  check();
};

test("bwrap が見つからないときは、Codex を動かさずに /code-review に戻す（終了コード 3）", () => {
  withPlace((p) => {
    fakeCodex(p, "echo 審査");
    fellBack(p, review(p, join(p.home, ".codex", "bin")), /bwrap が見つからない/);
  });
});

test("Codex が見つからないときは、bwrap を動かさずに /code-review に戻す", () => {
  withPlace((p) => {
    script(join(p.bin, "bwrap"), `touch '${p.marker}'`);
    fellBack(p, review(p, p.bin), /Codex が見つからない/);
  });
});

test("Codex の実体が、bwrap の中に見せる場所（~/.codex・/usr）の外にあるときは、/code-review に戻す", () => {
  withPlace((p) => {
    script(join(p.bin, "bwrap"), `touch '${p.marker}'`);
    script(join(p.bin, "codex"), `touch '${p.marker}'`);
    fellBack(p, review(p, p.bin), /見せる場所の外/);
  });
});

test("審査に渡せるのは、作業ツリーと git の管理場所の agent-review/ のファイルだけ（ほかは渡さずに止まる）", () => {
  withPlace((p) => {
    fakeCodex(p, "echo 審査");
    for (const file of [p.outside, join(p.gitDir, "config"), join(p.worktree, "missing.diff")]) {
      const r = review(p, withRealBwrap(p), [file]);
      assert.equal(r.status, 1, `${file}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /渡せません/);
      assert.ok(!existsSync(p.marker));
    }
    const none = review(p, withRealBwrap(p), []);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /使い方/);
  });
});

test("bwrap の中からは、作業ツリーの外のファイルも、直下の秘密の値のファイルも、親の環境変数も見えず、作業ツリーに書けない", () => {
  withPlace((p) => {
    fakeCodex(
      p,
      [
        `echo "引数: $*" | head -c 60; echo`,
        `[ -e '${p.outside}' ] && echo 外が見える || echo 外は見えない`,
        `[ -e '${p.gitDir}/config' ] && echo 管理場所が見える || echo 管理場所は見えない`,
        `cat '${p.review}' '${p.worktree}/README.md' '${p.worktree}/.dev.vars'`,
        `touch '${p.worktree}/written' 2>/dev/null && echo 書けた || echo 書けない`,
        "env",
      ].join("\n"),
    );
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /引数: exec -m gpt-6\.3-astra -s read-only/);
      for (const seen of [
        "外は見えない",
        "管理場所は見えない",
        "審査に渡すダミーの差分",
        "作業ツリーのファイル",
        "書けない",
      ]) {
        assert.ok(r.stdout.includes(seen), `${seen}: ${r.stdout}`);
      }
      for (const hidden of [
        "外が見える",
        "管理場所が見える",
        "直下に残った秘密のダミー",
        "親の環境変数のダミー",
        "書けた",
      ]) {
        assert.ok(!r.stdout.includes(hidden), `${hidden}: ${r.stdout}`);
      }
      assert.ok(!existsSync(join(p.worktree, "written")));
    });
  });
});

test("Codex が上限に当たったときは、ほかのモデルにせず /code-review に戻し、そのことを理由に出す", () => {
  withPlace((p) => {
    fakeCodex(p, `echo "ERROR: You've hit your usage limit. Try again later." >&2; exit 1`);
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => fellBack(p, r, /上限に当たった.*usage limit/));
  });
});

test("モデル（gpt-6.3-astra）が使えないときは、ほかのモデルにせず /code-review に戻し、そのことを理由に出す", () => {
  withPlace((p) => {
    fakeCodex(
      p,
      `echo "ERROR: The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account." >&2; exit 1`,
    );
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => fellBack(p, r, /モデル（gpt-6\.3-astra）が使えない/));
  });
});

test("ChatGPT のアカウントでログインしていない（ログインが無い、API キー）ときは、Codex で審査せずに /code-review に戻す", () => {
  for (const [login, reason] of [
    ["echo 'Not logged in' >&2; exit 1", /ログインしていない/],
    ["echo 'Logged in using an API key - sk-dummy' >&2", /API キー/],
  ] as const) {
    withPlace((p) => {
      fakeCodex(p, `echo 審査した; touch '${p.worktree}/reviewed'`, login);
      const r = review(p, withRealBwrap(p));
      inBwrap(p, r, () => {
        fellBack(p, r, reason);
        assert.ok(!r.stdout.includes("審査した") && !r.stdout.includes("sk-dummy"), r.stdout);
      });
    });
  }
});

test("Codex が審査の結果を出さずに終わったときも、/code-review に戻す", () => {
  withPlace((p) => {
    fakeCodex(p, "exit 0");
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => fellBack(p, r, /結果を出さなかった/));
  });
});
