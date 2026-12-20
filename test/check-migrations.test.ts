// 当て済みのマイグレーションの変更を止める検査（scripts/check-migrations.mjs）。
// 一時的な git リポジトリ（origin/main に 0001 がある）を作り、その中で検査を実行する
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-migrations.mjs", import.meta.url));
const VERIFY = fileURLToPath(new URL("../kit/verify.mjs", import.meta.url));

/** dir のリポジトリで git を動かす（コミットの名前は仮のもの） */
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd: dir,
    stdio: "ignore",
  });

/** origin/main に migrations/0001_init.sql がある作業用のリポジトリ（feature ブランチ） */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "check-migrations-"));
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, "migrations"));
  writeFileSync(join(dir, "migrations/0001_init.sql"), 'create table "a" ("id" text);\n');
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  const origin = join(dir, ".git", "remote.git");
  git(dir, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  git(dir, "remote", "set-head", "origin", "main");
  git(dir, "switch", "-q", "-c", "feature");
  return dir;
}

const check = (dir: string) => spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });

test("新しいマイグレーションを足すだけなら、コミットしても通る", (t) => {
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "migrations/0002_add.sql"), 'alter table "a" add column "b" text;\n');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "add");
  assert.equal(check(dir).status, 0);
});

test("当て済みのマイグレーションを書き換える・消す・名前を変えると止める（コミット前の変更も）", (t) => {
  for (const change of [
    (dir: string) => writeFileSync(join(dir, "migrations/0001_init.sql"), 'create table "a" ("id" integer);\n'),
    (dir: string) => rmSync(join(dir, "migrations/0001_init.sql")),
    (dir: string) => renameSync(join(dir, "migrations/0001_init.sql"), join(dir, "migrations/0001_first.sql")),
  ]) {
    const dir = repo();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    change(dir);
    git(dir, "add", "-A");
    const r = check(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /当て済みのマイグレーションを変えています/);
    assert.match(r.stderr, /0001_init\.sql/);
  }
});

test("手元の検査は、origin に届かなくても取得済みの origin/HEAD と比べる（ネットを使わない）", (t) => {
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "remote", "set-url", "origin", join(dir, "unreachable.git"));
  const passed = check(dir);
  assert.equal(passed.status, 0, passed.stderr);
  writeFileSync(join(dir, "migrations/0001_init.sql"), 'create table "a" ("id" integer);\n');
  const stopped = check(dir);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /当て済みのマイグレーションを変えています/);
});

test("CI と隔離環境では、取得時に照合した既定と origin/HEAD が食い違えば検査を止める", (t) => {
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "update-ref", "refs/remotes/origin/master", "HEAD");
  git(dir, "symbolic-ref", "refs/kit/checkout", "refs/remotes/origin/main");
  git(dir, "remote", "set-head", "origin", "master");
  const result = check(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /一致しません/);
});

test("手元の origin/HEAD がリモートの既定より古いときは、local-test を記録する確かめ（verify.mjs）を始めない", (t) => {
  // 手元の検査は取得済みの値と比べるので、古い origin/HEAD とは照合しない。マージに要る local-test と CI がリモートと照合する
  const dir = repo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "update-ref", "refs/remotes/origin/master", "HEAD");
  git(dir, "remote", "set-head", "origin", "master");
  for (const name of ["kit.config.json", ".nvmrc"])
    copyFileSync(new URL(`../${name}`, import.meta.url), join(dir, name));
  const result = spawnSync("node", [VERIFY], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /origin\/HEAD がリモートの既定と一致しません/);
});
