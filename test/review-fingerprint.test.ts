// PR の差分の指紋（kit/review-fingerprint.mjs）。審査の合格を、どの差分を審査したかに結び付けるために使う。
// 一時的な git リポジトリ（main と、PR のブランチ feature）を作り、その中で確かめる
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { diffFingerprint } from "../kit/review-fingerprint.mjs";

/** dir のリポジトリで git を動かす（コミットの名前は仮のもの） */
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd: dir,
    stdio: "ignore",
  });

/** main に a.txt・b.txt があり、feature で a.txt を変えたリポジトリ */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "review-fingerprint-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a1\na2\na3\n");
  writeFileSync(join(dir, "b.txt"), "b1\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "switch", "-q", "-c", "feature");
  writeFileSync(join(dir, "a.txt"), "a1\nA2\na3\n");
  git(dir, "commit", "-q", "-am", "feature");
  return dir;
}

test("main の関係のないファイルの変更を取り込んでも、PR の差分の指紋は変わらない", (t) => {
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = diffFingerprint("main", "feature", dir);
  assert.match(before ?? "", /^[0-9a-f]{64}$/);
  git(dir, "switch", "-q", "main");
  writeFileSync(join(dir, "b.txt"), "b1\nb2\n");
  git(dir, "commit", "-q", "-am", "main moves");
  git(dir, "switch", "-q", "feature");
  git(dir, "merge", "-q", "--no-edit", "main");
  assert.equal(diffFingerprint("main", "feature", dir), before);
});

test("PR の差分を変えると、指紋が変わる", (t) => {
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = diffFingerprint("main", "feature", dir);
  writeFileSync(join(dir, "a.txt"), "a1\nA2\nA3\n");
  git(dir, "commit", "-q", "-am", "more");
  assert.notEqual(diffFingerprint("main", "feature", dir), before);
});

test("空白だけ・バイナリの中身・ファイルのモードの変更でも、指紋が変わる（審査の後に意味を変えた差分を通さない）", (t) => {
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.txt"), 'const s = "a b";\nkey:\n  child: 1\n');
  writeFileSync(join(dir, "logo.bin"), new Uint8Array([0, 1, 2, 3, 255]));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "reviewed");
  const reviewed = diffFingerprint("main", "feature", dir);
  /** file に text を書いて git に載せる */
  const put = (file: string, text: string | Uint8Array) => {
    writeFileSync(join(dir, file), text);
    git(dir, "add", file);
  };
  const changes: [string, () => void][] = [
    ["文字列の中の空白", () => put("a.txt", 'const s = "ab";\nkey:\n  child: 1\n')],
    ["字下げ", () => put("a.txt", 'const s = "a b";\nkey:\nchild: 1\n')],
    ["バイナリの中身", () => put("logo.bin", new Uint8Array([0, 1, 2, 3, 254]))],
    // モードは git に直接付ける（Windows の git はファイルのモードを見ない。core.filemode が false）。git add はしない
    // （作業ツリーのモードで戻すため）
    ["ファイルのモード", () => git(dir, "update-index", "--chmod=+x", "a.txt")],
  ];
  for (const [why, change] of changes) {
    git(dir, "switch", "-q", "--detach", "feature");
    change();
    git(dir, "commit", "-q", "-m", why);
    assert.notEqual(diffFingerprint("main", "HEAD", dir), reviewed, why);
  }
});

test("差分が無いか、コミットが無ければ null", (t) => {
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(diffFingerprint("main", "main", dir), null);
  assert.equal(diffFingerprint("main", "no-such-branch", dir), null);
});
