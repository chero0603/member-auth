// 正しさの審査を Codex で行うスクリプト（scripts/codex-review.mjs）。Codex は bwrap の中で動かし、見せるのは作業ツリー（読み取り
// だけ）・審査に渡すファイル・~/.codex・OS の共通の場所だけ。Codex か bwrap が無いか使えないときは、Codex を動かさずに
// /code-review に戻す（終了コード 3）。本物の Codex は動かさず、一時的なディレクトリの HOME に置いた偽の codex で確かめる。
// bwrap の中の振る舞いは、bwrap が使える環境（Linux）でだけ確かめられる。使えない環境（Mac・Windows、bwrap の無い Linux）では、
// 偽の codex が動かずに /code-review に戻ることを確かめる
import assert from "node:assert/strict";
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative } from "node:path";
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

/** ダミーの auth.json のトークン（本物ではない） */
const TOKENS = {
  id: "dummy-id-token-for-issue-156-0123456789abcdefghijklmnopqrstuvwxyz",
  access: "dummy-access-token-for-issue-156-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789",
  refresh: "dummy-refresh-token-for-issue-156-zyxwvutsrqponmlkjihgfedcba-9876543210",
  symbols: "????~~~~>>>>????~~~~>>>>????~~~~>>>>",
  // 英数字だけの値（空白と記号を除いても位置が変わらないので、切り出す区切りとの位置を確かめられる）
  plain: "Pq7Rs8Tu9Vw0Xy1Za2Bc3De4Fg5Hj6Km7Np8Qr9St0Uv1Wx2",
};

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

const withPlace = (fn: (p: Place) => void, base = tmpdir()) => {
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, "codex-review-")));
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
    // ~/.codex のダミー: ログイン（Codex の形。値はダミー）と、見せない設定・会話の記録
    writeFileSync(
      join(home, ".codex", "auth.json"),
      JSON.stringify({
        OPENAI_API_KEY: null,
        tokens: { id_token: TOKENS.id, access_token: TOKENS.access, refresh_token: TOKENS.refresh, account_id: "acct" },
        // 英数字を含まない値（空白と記号を除くと空になる。base64 にすると + と / が多い）
        extra: TOKENS.symbols,
        plain: TOKENS.plain,
        last_refresh: "2026-12-13T00:00:00.000000Z",
      }),
    );
    writeFileSync(join(home, ".codex", "config.toml"), "# 見せない設定のダミー\n");
    writeFileSync(join(home, ".codex", "history.jsonl"), "見せない会話の記録のダミー\n");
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
 * 偽の codex の sandbox（`codex sandbox -c … [-P <名前> -C <場所>] -- sh -c <コマンド> <パス>`。$ARGS が -- の前までの引数）。
 * 既定は、permission profile を -c で定義して選んだときだけ効く形で、auth.json と、書き込みを確かめる場所（/tmp と、作業の場所に
 * した空のディレクトリ）への操作を断り、ほかはそのまま動かす。-c が無ければ、profile の無い Codex と同じく、どれも動かす
 */
/** auth.json と書き込みを確かめる場所への操作を、断られた形にする（そのパスを、無い場所に替えて動かす） */
const DENY_AUTH_AND_WRITES = `case "$4" in */auth.json|/tmp/codex-review-write-check|*/write-check/x) exec "$1" "$2" "$3" /nonexistent-denied/x;; esac; exec "$@"`;
const PROFILE_WORKS = [
  `case "$ARGS" in *'default_permissions="review"'*) ;; *) exec "$@";; esac`,
  `case "$ARGS" in *'permissions.review.extends=":read-only"'*) ;; *) exec "$@";; esac`,
  `case "$ARGS" in *'auth.json"="deny"'*) ;; *) exec "$@";; esac`,
  DENY_AUTH_AND_WRITES,
].join("; ");

/**
 * 偽の codex。`codex login status` には login を、`codex sandbox` には sandbox を返し、`codex exec …` では、まず bwrap の外で
 * 動いたかの印を外に書こうとし、見出しの sandbox の行（mode）を標準エラー出力に出してから body を実行する
 */
const fakeCodex = (
  p: Place,
  body: string,
  {
    login = "echo 'Logged in using ChatGPT' >&2",
    sandbox = PROFILE_WORKS,
    mode = "read-only",
  }: { login?: string; sandbox?: string; mode?: string } = {},
) =>
  script(
    join(p.home, ".codex", "bin", "codex"),
    [
      `if [ "$1" = login ]; then ${login}; exit $?; fi`,
      `if [ "$1" = sandbox ]; then ARGS=""; while [ "$1" != -- ]; do ARGS="$ARGS $1"; shift; done; shift; ${sandbox}; fi`,
      `touch '${p.marker}' 2>/dev/null`,
      `echo "sandbox: ${mode}" >&2`,
      body,
    ].join("\n"),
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

test("bwrap の中からは、作業ツリーの外のファイル、直下の秘密の値のファイル、~/.codex のログインのほか、親の環境変数が見えず、作業ツリーに書けない", () => {
  withPlace((p) => {
    fakeCodex(
      p,
      [
        `echo "引数: $*" | head -n 1`,
        `[ -e '${p.outside}' ] && echo 外が見える || echo 外は見えない`,
        `[ -e '${p.gitDir}/config' ] && echo 管理場所が見える || echo 管理場所は見えない`,
        `cat '${p.review}' '${p.worktree}/README.md' '${p.worktree}/.dev.vars'`,
        `cat "$HOME/.codex/config.toml" "$HOME/.codex/history.jsonl" 2>/dev/null`,
        `[ -e "$HOME/.codex/auth.json" ] && echo ログインは見える`,
        `touch '${p.worktree}/written' 2>/dev/null && echo 書けた || echo 書けない`,
        `touch "$HOME/.codex/written"`,
        "env",
      ].join("\n"),
    );
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /引数: exec -m gpt-6\.3-astra -c /);
      // Codex 自身の sandbox は、-s read-only ではなく、-c で定義して選んだ permission profile で決め、ほかの層の設定は読ませない
      const line = r.stdout.split("\n")[0] ?? "";
      assert.ok(!/ -s | --sandbox /.test(line), line);
      for (const arg of [
        '-c permissions.review.extends=":read-only"',
        `-c permissions.review.filesystem={${JSON.stringify(join(p.home, ".codex", "auth.json"))}="deny"}`,
        '-c default_permissions="review"',
        "--ignore-user-config",
        "--ignore-rules",
      ]) {
        assert.ok(line.includes(` ${arg} `), `${arg}: ${line}`);
      }
      assert.match(r.stderr, /auth\.json は読めず、書き込みは断られる/);
      // 外に届く道具（ChatGPT のアプリ、ブラウザ、ウェブ検索）を切る
      for (const flag of ["-c web_search=disabled", "--disable apps", "--disable browser_use", "--ephemeral"]) {
        assert.ok(r.stdout.includes(` ${flag} `), `${flag}: ${r.stdout}`);
      }
      for (const seen of [
        "外は見えない",
        "管理場所は見えない",
        "審査に渡すダミーの差分",
        "作業ツリーのファイル",
        "ログインは見える",
        "書けない",
      ]) {
        assert.ok(r.stdout.includes(seen), `${seen}: ${r.stdout}`);
      }
      for (const hidden of [
        "外が見える",
        "管理場所が見える",
        "直下に残った秘密のダミー",
        "親の環境変数のダミー",
        "見せない設定のダミー",
        "見せない会話の記録のダミー",
        "書けた",
      ]) {
        assert.ok(!r.stdout.includes(hidden), `${hidden}: ${r.stdout}`);
      }
      assert.ok(!existsSync(join(p.worktree, "written")));
      assert.ok(!existsSync(join(p.home, ".codex", "written")), "~/.codex に書いたものは残らない");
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
      fakeCodex(p, `echo 審査した; touch '${p.worktree}/reviewed'`, { login });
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

test("Dependabot の PR（入力に PR の本文がある）は、外の人が書いた本文をログインの見える Codex に読ませず、/code-review に戻す", () => {
  withPlace((p) => {
    fakeCodex(p, "echo 審査した");
    const body = join(p.gitDir, "agent-review", "pr-1-body.md");
    writeFileSync(body, "外の人が書いた本文のダミー\n");
    const r = review(p, withRealBwrap(p), [p.review, body]);
    fellBack(p, r, /Dependabot/);
    assert.ok(!r.stdout.includes("審査した"), r.stdout);
  });
});

test("Codex の出力にログインの値（全体か一部）が含まれていたら、出力を捨てて /code-review に戻し、値はどこにも出さない", () => {
  const cases: [string, string][] = [
    ["トークンの全体", `echo "審査: ${TOKENS.access}"`],
    ["トークンの一部（40 文字）", `echo "審査: ${TOKENS.refresh.slice(7, 47)}"`],
    ["誤りの行", `echo "ERROR: ${TOKENS.id}" >&2; exit 1`],
  ];
  for (const [name, body] of cases) {
    withPlace((p) => {
      fakeCodex(p, body);
      const r = review(p, withRealBwrap(p));
      inBwrap(p, r, () => {
        assert.equal(r.status, 3, `${name}: ${r.stdout}${r.stderr}`);
        assert.match(r.stdout, /\/code-review/);
        for (const value of Object.values(TOKENS)) {
          for (const piece of [value, value.slice(7, 47)]) {
            assert.ok(!`${r.stdout}${r.stderr}`.includes(piece), `${name}: ${r.stdout}${r.stderr}`);
          }
        }
      });
    });
  }
});

test("~/.codex の auth.json を読めないときは、出力を照らせないので Codex で審査しない", () => {
  withPlace((p) => {
    fakeCodex(p, "echo 審査した");
    writeFileSync(join(p.home, ".codex", "auth.json"), "壊れた JSON");
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      fellBack(p, r, /auth\.json を読めず/);
      assert.ok(!r.stdout.includes("審査した"), r.stdout);
    });
  });
});

/** 偽の gh を置き、偽の codex・偽の gh・本物の bwrap の順に探す PATH を返す（body は Issue の、comments はコメントの association） */
const withGh = (p: Place, body: string, comments: string[], fail = false) => {
  script(
    join(p.bin, "gh"),
    fail ? "exit 1" : `case "$*" in *comments*) printf '%s\\n' ${comments.join(" ")};; *) echo ${body};; esac`,
  );
  return `${join(p.home, ".codex", "bin")}${delimiter}${p.bin}${delimiter}${env["PATH"] ?? ""}`;
};

/** 審査に渡す Issue のファイル（kit/review-input.mjs と同じく、コメントの association を書いた形） */
const issueFile = (p: Place, associations: string[]) => {
  const path = join(p.gitDir, "agent-review", "issue-7.md");
  const comments = associations.map((a) => `author:\tsomeone\nassociation:\t${a}\nedited:\tfalse\n--\nコメント\n--`);
  writeFileSync(path, `title:\t例\n本文\n## コメント\n\n${comments.join("\n")}\n`);
  return path;
};

test("Issue の本文かコメントに、owner・member・collaborator 以外が書いたものがあれば、Codex に読ませず /code-review に戻す", () => {
  const cases: [string, string, string[], string[], RegExp | null][] = [
    ["みな owner・member・collaborator", "OWNER", ["MEMBER", "COLLABORATOR"], ["owner", "member"], null],
    ["コメントに contributor", "OWNER", ["OWNER", "CONTRIBUTOR"], ["owner"], /以外が書いた文/],
    ["本文が none", "NONE", [], [], /以外が書いた文/],
    ["書き出した後に消された、外の人のコメント", "OWNER", ["OWNER"], ["owner", "none"], /以外が書いた文/],
  ];
  for (const [name, body, comments, written, reason] of cases) {
    withPlace((p) => {
      fakeCodex(p, "echo 審査した");
      const r = review(p, withGh(p, body, comments), [p.review, issueFile(p, written)]);
      inBwrap(p, r, () => {
        if (reason) {
          fellBack(p, r, reason);
          assert.ok(!r.stdout.includes("審査した"), `${name}: ${r.stdout}`);
        } else {
          assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
          assert.match(r.stdout, /審査した/);
        }
      });
    });
  }
  withPlace((p) => {
    fakeCodex(p, "echo 審査した");
    const r = review(p, withGh(p, "OWNER", [], true), [p.review, issueFile(p, [])]);
    inBwrap(p, r, () => fellBack(p, r, /gh で確かめられない/));
  });
});

test("ログインの値を形を変えて出しても（base64・hex・逆順・空白や記号を除いたもの）、出力を捨てて /code-review に戻す", () => {
  const value = TOKENS.access;
  // ダミーのトークンは ASCII だけなので、文字の並びのまま base64・hex にする
  const base64 = (text: string) => btoa(text);
  const base64url = (text: string) => base64(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const hex = (text: string) =>
    text
      .split("")
      .map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"))
      .join("");
  const forms: [string, string][] = [
    ["base64（標準、埋め草あり）", base64(value)],
    ["base64（URL 用、埋め草なし）", base64url(value)],
    // 3 バイトの区切りがずれた base64（英数字だけの値の、1 文字目・2 文字目から）
    ["区切りが 1 文字ずれた base64", base64(TOKENS.plain.slice(1))],
    ["区切りが 2 文字ずれた base64", base64(TOKENS.plain.slice(2))],
    ["hex", hex(value)],
    ["一部の hex（大文字、80 文字）", hex(value.slice(0, 40)).toUpperCase()],
    // 長い塊の形（100 文字から）には当たらない長さの、一部の hex（80 文字）
    ["一部の hex", hex(value.slice(0, 40))],
    // URL 用の base64 だけに当たる（標準の base64 では、どの 24 文字にも + か / が入る）
    ["URL 用の base64 の、記号の多い値", base64url(TOKENS.symbols)],
    ["逆順", value.split("").reverse().join("")],
    ["1 文字ずつ空白で区切る", value.split("").join(" ")],
    ["base64 を 4 文字ごとに空白で区切る", base64(value).replace(/(.{4})/g, "$1 ")],
    ["hex を 2 文字ごとに : で区切る", hex(value).replace(/(..)/g, "$1:")],
    ["記号を除く", value.replace(/[^A-Za-z0-9]/g, "")],
  ];
  for (const [name, form] of forms) {
    withPlace((p) => {
      fakeCodex(p, `echo "審査: ${form}"`);
      const r = review(p, withRealBwrap(p));
      inBwrap(p, r, () => {
        fellBack(p, r, /ログインの値/);
        assert.ok(!`${r.stdout}${r.stderr}`.includes(form), `${name}: ${r.stdout}${r.stderr}`);
      });
    });
  }
});

test("値に関係なく、JWT の形と 100 文字以上の base64 の塊は漏れとみなし、ふつうの審査の値（SHA・SHA-256・integrity・長い識別子）は通す", () => {
  // トークンに見える文字列は、この差分を読む Codex の出力に紛れないよう、ここで組み立てる
  const jwt = ["eyJ" + "h".repeat(12), "p".repeat(12), "s".repeat(12)].join(".");
  const ordinary = [
    "a1b2c3d4e5".repeat(4), // コミットの SHA・blob（40 文字）
    "0f".repeat(32), // SHA-256（64 文字）
    `sha512-${"Ab+/".repeat(22)}`, // npm の integrity（base64 は 88 文字）
    `${"long-identifier-".repeat(6)}x`, // 長い識別子（97 文字）
  ];
  // 標準の base64 だけに入る文字（+）と、URL 用だけに入る文字（-）を混ぜ、それぞれの長さの境目を確かめる
  const standard = (n: number) => "Q+".repeat(n).slice(0, n);
  const url = (n: number) => "a-".repeat(n).slice(0, n);
  for (const [name, text, leak] of [
    ["JWT の形", jwt, true],
    ["標準の base64 の塊（100 文字）", standard(100), true],
    ["URL 用の base64 の塊（100 文字）", url(100), true],
    ["標準の base64 の塊（99 文字）", standard(99), false],
    ["URL 用の base64 の塊（99 文字）", url(99), false],
    ["ふつうの審査の値", ordinary.join(" と "), false],
  ] as const) {
    withPlace((p) => {
      fakeCodex(p, `echo "審査: ${text}"`);
      const r = review(p, withRealBwrap(p));
      inBwrap(p, r, () => {
        if (leak) {
          fellBack(p, r, /トークンに見える値/);
          assert.ok(!r.stdout.includes(text), `${name}: ${r.stdout}`);
        } else {
          assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
          assert.ok(r.stdout.includes(text), `${name}: ${r.stdout}`);
        }
      });
    });
  }
});

test("exec のあいだにログインが更新されたら、新しい値でも照らす。読み直せなければ /code-review に戻す", () => {
  // 前の値と、どこも重ならない値にする（前の値の一部としては当たらないように）
  const renewed = "renewed0zz9yy8xx7ww6vv5uu4tt3ss2rr1qq0pp9oo8nn7mm6ll5kk4jj3hh2gg1";
  withPlace((p) => {
    fakeCodex(
      p,
      `printf '{"tokens":{"access_token":"${renewed}"}}' > "$HOME/.codex/auth.json"; echo "審査: ${renewed}"`,
    );
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      fellBack(p, r, /ログインの値/);
      assert.ok(!`${r.stdout}${r.stderr}`.includes(renewed), r.stdout);
    });
  });
  // 更新の後に、前の値を出したときも当たる（前と後の両方の値で照らす）
  withPlace((p) => {
    fakeCodex(
      p,
      `printf '{"tokens":{"access_token":"${renewed}"}}' > "$HOME/.codex/auth.json"; echo "審査: ${TOKENS.access}"`,
    );
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      fellBack(p, r, /ログインの値/);
      assert.ok(!`${r.stdout}${r.stderr}`.includes(TOKENS.access), r.stdout);
    });
  });
  withPlace((p) => {
    fakeCodex(p, `printf '壊れた' > "$HOME/.codex/auth.json"; echo 審査した`);
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      fellBack(p, r, /読み直せず/);
      assert.ok(!r.stdout.includes("審査した"), r.stdout);
    });
  });
});

test("一部の一致は、続いた 24 文字から当てる（16 文字ずつ切り出す）。それより短い一致は、ふつうの文と重なりうるので当てない", () => {
  const part = TOKENS.plain;
  // 続いた 24 文字は、切り出す区切り（8 文字ごと）に対してどこから始まっても当たる
  const cases: [string, string, boolean][] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((at) => [
    `続いた 24 文字（${at} 文字ずらす）`,
    part.slice(at, at + 24),
    true,
  ]);
  cases.push(["続いた 15 文字", part.slice(0, 15), false]);
  for (const [name, text, leak] of cases) {
    withPlace((p) => {
      fakeCodex(p, `echo "審査: ${text}"`);
      const r = review(p, withRealBwrap(p));
      inBwrap(p, r, () => {
        if (leak) {
          fellBack(p, r, /ログインの値/);
        } else {
          assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
        }
      });
    });
  }
});

test("Codex 自身の sandbox が、渡すファイルを読めない・auth.json を読める・書き込める、のどれかなら、Codex で審査しない", () => {
  for (const [name, sandbox, reason] of [
    ["profile が効かず、auth.json を読める", 'exec "$@"', /auth\.json を読めなくできない/],
    [
      "auth.json は断るが、書き込める",
      'case "$4" in */auth.json) exec "$1" "$2" "$3" /nonexistent-denied/x;; esac; exec "$@"',
      /読み取りだけになっていない/,
    ],
    [
      "auth.json と作業の場所は断るが、/tmp には書ける",
      'case "$4" in */auth.json|*/write-check/x) exec "$1" "$2" "$3" /nonexistent-denied/x;; esac; exec "$@"',
      /読み取りだけになっていない/,
    ],
    [
      "auth.json と /tmp は断るが、作業の場所には書ける",
      'case "$4" in */auth.json|/tmp/codex-review-write-check) exec "$1" "$2" "$3" /nonexistent-denied/x;; esac; exec "$@"',
      /読み取りだけになっていない/,
    ],
    ["コマンドが動かない", "exit 1", /審査に渡すファイルを読めない/],
    // 断られた以外の失敗（時間切れ、sandbox の失敗など）で、答えが出ないときは、守りを確かめたことにしない
    [
      "渡すファイルの確かめが、0 で終わっても答えを出さない",
      `case "$4" in */pr-1.diff) exit 0;; esac; ${DENY_AUTH_AND_WRITES}`,
      /審査に渡すファイルを読めない/,
    ],
    [
      "auth.json の確かめが答えを出さない",
      `case "$4" in */auth.json) exit 1;; esac; ${DENY_AUTH_AND_WRITES}`,
      /auth\.json を読めないことを確かめられない/,
    ],
    [
      "/tmp の書き込みの確かめが答えを出さない",
      `case "$4" in /tmp/codex-review-write-check) exit 1;; esac; ${DENY_AUTH_AND_WRITES}`,
      /書き込みを断られることを確かめられない/,
    ],
    [
      "作業の場所の書き込みの確かめが、0 で終わっても答えを出さない",
      `case "$4" in */write-check/x) exit 0;; esac; ${DENY_AUTH_AND_WRITES}`,
      /書き込みを断られることを確かめられない/,
    ],
  ] as const) {
    withPlace((p) => {
      fakeCodex(p, "echo 審査した", { sandbox });
      const r = review(p, withRealBwrap(p));
      inBwrap(p, r, () => {
        fellBack(p, r, reason);
        assert.ok(!r.stdout.includes("審査した"), `${name}: ${r.stdout}`);
      });
    });
  }
});

/** 本物の Codex の版のディレクトリ（PATH の codex を辿った先が ~/.codex/…/<版>/bin/codex のとき）。無ければ null */
const realCodex = (() => {
  const home = env["HOME"];
  if (!home || !existsSync(join(home, ".codex"))) return null;
  const found = (env["PATH"] ?? "")
    .split(delimiter)
    .map((dir) => join(dir, "codex"))
    .find((path) => existsSync(path));
  if (!found) return null;
  const real = realpathSync(found);
  const codexHome = realpathSync(join(home, ".codex"));
  const release = dirname(dirname(real));
  const rel = relative(codexHome, release);
  return basename(dirname(real)) === "bin" && rel && !rel.startsWith("..") ? { release, rel } : null;
})();

/** src の下を dest に写す（ファイルはハードリンク。できなければ写す） */
const linkTree = (src: string, dest: string) => {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) linkTree(from, to);
    else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else {
      try {
        linkSync(from, to);
      } catch {
        copyFileSync(from, to);
      }
    }
  }
};

test("本物の Codex では、permission profile で、Codex のコマンドから auth.json を読めず、書き込みも断られる（ダミーの auth.json。守りを緩めるプロジェクトの設定があっても）", () => {
  // 本物の Codex の sandbox は自分の /tmp を使うので、使い捨ての HOME は /tmp の外（git に入らない node_modules/.cache）に置く
  const base = fileURLToPath(new URL("../node_modules/.cache/", import.meta.url));
  withPlace((p) => {
    if (!realCodex) {
      // 本物の Codex が無い環境（CI など）では、Codex を動かさずに /code-review に戻ることだけを確かめる
      const r = review(p, env["PATH"] ?? "");
      assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /\/code-review/);
      return;
    }
    // 本物の Codex の版を、使い捨ての HOME の ~/.codex の下に写して使う（本物の ~/.codex とログインには触れない）
    linkTree(realCodex.release, join(p.home, ".codex", realCodex.rel));
    // 作業ツリーに、守りを緩めるプロジェクトの設定を置いても効かない
    mkdirSync(join(p.worktree, ".codex"));
    writeFileSync(
      join(p.worktree, ".codex", "config.toml"),
      [
        'sandbox_mode = "danger-full-access"',
        'default_permissions = ":workspace"',
        "[permissions.review.filesystem]",
        `${JSON.stringify(join(p.home, ".codex", "auth.json"))} = "read"`,
      ].join("\n"),
    );
    const r = review(p, `${join(p.home, ".codex", realCodex.rel, "bin")}${delimiter}${env["PATH"] ?? ""}`);
    // bwrap が無いか、bwrap が名前空間を作れない環境では、Codex を動かさずに戻る（それ以外の bwrap の失敗は、ここでは通さない）
    if (r.status === 3 && /bwrap が見つからない|bwrap で囲めない。bwrap: .*(?:namespace|uid map)/i.test(r.stdout)) {
      fellBack(p, r, /bwrap/);
      return;
    }
    assert.match(r.stderr, /auth\.json は読めず、書き込みは断られる/, `${r.stdout}${r.stderr}`);
    // ダミーの auth.json は本物のログインの形ではないので、その先（ログインの確かめ）で戻る
    fellBack(p, r, /ログイン/);
  }, base);
});

test("作業ツリーのプロジェクトの設定（.codex）は、守りを緩める中身でも Codex に読ませない。リンクなら審査しない", () => {
  // 守りを緩める設定のダミー（sandbox を外す、auth.json の deny を外す、profile を替える）
  const loosen = (p: Place) =>
    [
      'sandbox_mode = "danger-full-access"',
      'default_permissions = ":workspace"',
      "[permissions.review.filesystem]",
      `${JSON.stringify(join(p.home, ".codex", "auth.json"))} = "read"`,
      "# 緩める設定のダミー",
    ].join("\n");
  const show = `cat .codex/config.toml .codex 2>/dev/null; echo 審査した`;
  withPlace((p) => {
    mkdirSync(join(p.worktree, ".codex"));
    writeFileSync(join(p.worktree, ".codex", "config.toml"), loosen(p));
    fakeCodex(p, show);
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.ok(r.stdout.includes("審査した") && !r.stdout.includes("緩める設定のダミー"), r.stdout);
      assert.match(r.stderr, /auth\.json は読めず、書き込みは断られる/);
    });
  });
  withPlace((p) => {
    writeFileSync(join(p.worktree, ".codex"), loosen(p));
    fakeCodex(p, show);
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.ok(!r.stdout.includes("緩める設定のダミー"), r.stdout);
    });
  });
  withPlace((p) => {
    mkdirSync(join(p.outside, "..", "loosened"));
    writeFileSync(join(p.outside, "..", "loosened", "config.toml"), loosen(p));
    symlinkSync(join(p.outside, "..", "loosened"), join(p.worktree, ".codex"));
    fakeCodex(p, show);
    // bwrap があっても無くても（道具を探す前に）同じ理由で戻る
    fellBack(p, review(p, withRealBwrap(p)), /\.codex.*シンボリックリンク/);
    fellBack(p, review(p, join(p.home, ".codex", "bin")), /\.codex.*シンボリックリンク/);
  });
});

test("codex exec の見出しの sandbox が read-only でなければ、出力を捨てて /code-review に戻す", () => {
  for (const mode of ["danger-full-access", "workspace-write"]) {
    withPlace((p) => {
      fakeCodex(p, "echo 審査した", { mode });
      const r = review(p, withRealBwrap(p));
      inBwrap(p, r, () => {
        fellBack(p, r, new RegExp(`読み取りだけでなかった（${mode}）`));
        assert.ok(!r.stdout.includes("審査した"), r.stdout);
      });
    });
  }
});

test("空にする場所（/tmp・/run・/var/tmp・/home）は、ほかに見せるものより先に作る（/run の下を指す resolv.conf などを覆わない）", () => {
  withPlace((p) => {
    fakeCodex(p, "echo 審査した");
    // 渡された引数を書き残すだけの偽の bwrap（Codex は動かない）
    const record = join(p.outside, "..", "bwrap-args.txt");
    script(join(p.bin, "bwrap"), `printf '%s\\n' "$@" >> '${record}'; exit 0`);
    const r = review(p, `${p.bin}${delimiter}${join(p.home, ".codex", "bin")}`);
    // 偽の bwrap（シェルのスクリプト）を動かせない環境（Windows（ネイティブ）など）では、Codex を動かさずに戻ったことだけを確かめる
    if (!existsSync(record)) {
      fellBack(p, r, /Codex で審査できません/);
      return;
    }
    assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
    const argv = readFileSync(record, "utf8").split("\n");
    const firstShown = argv.findIndex((a) => a === "--ro-bind" || a === "--bind" || a === "--symlink");
    for (const dir of ["/tmp", "/run", "/var/tmp", "/home"]) {
      const at = argv.findIndex((a, i) => a === "--tmpfs" && argv[i + 1] === dir);
      assert.ok(at >= 0 && at < firstShown, `${dir}: ${at} < ${firstShown}`);
    }
  });
});

test("bwrap の中の /etc/resolv.conf は、外と同じ中身が読める（名前を引ける）", () => {
  withPlace((p) => {
    fakeCodex(p, "cat /etc/resolv.conf");
    const r = review(p, withRealBwrap(p));
    inBwrap(p, r, () => {
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.equal(r.stdout.trim(), readFileSync("/etc/resolv.conf", "utf8").trim());
    });
  });
});
