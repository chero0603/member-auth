// 本番へのデプロイが要るか（kit/deploy-pending.mjs）。一時的な git リポジトリ（GitHub の代わりの bare リポジトリを origin にする）で、
// deployed タグが無いとき、タグから origin/main までに本番に出るファイル（kit.config.json の deployPaths）の変更が無いとき・
// あるときを確かめる。タグは、人がデプロイする別の clone から origin に送り、確かめる clone は手元にタグを持たない
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../kit/config.ts";

const PENDING = fileURLToPath(new URL("../kit/deploy-pending.mjs", import.meta.url));
const CONFIG = fileURLToPath(new URL("../kit.config.json", import.meta.url));

/**
 * dir のリポジトリで git を動かす（コミットの名前は仮のもの）。Copilot CLI と同じく safe.bareRepository=explicit を付け、
 * bare リポジトリ（origin）は作業ディレクトリにせず --git-dir で指す
 */
const git = (dir: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "safe.bareRepository=explicit", ...args],
    {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );

/** dir で path を書いてコミットし、origin の main に送る */
function commit(dir: string, path: string, subject: string) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), `${subject}\n`);
  git(dir, "add", path);
  git(dir, "commit", "-q", "-m", subject);
  git(dir, "push", "-q", "origin", "main");
}

/**
 * origin と、本番に出るファイル（deployPaths。null なら書かない）を書いた kit.config.json がある clone（確かめる側）と、
 * 人がデプロイする側の clone
 */
function repos(deployPaths: string[] | null = ["src/", "app.jsonc", "deps.lock"]) {
  const base = mkdtempSync(join(tmpdir(), "deploy-pending-"));
  const origin = join(base, "origin.git");
  const work = join(base, "work");
  const deployer = join(base, "deployer");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", work);
  const config: unknown = JSON.parse(readFileSync(CONFIG, "utf8"));
  assert.ok(isRecord(config));
  const written: Record<string, unknown> = { ...config };
  delete written["deployPaths"];
  if (deployPaths) written["deployPaths"] = deployPaths;
  writeFileSync(join(work, "kit.config.json"), JSON.stringify(written));
  git(work, "add", "kit.config.json");
  git(work, "commit", "-q", "-m", "init");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, deployer);
  return { work, deployer, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

/** デプロイした側で origin/main を取ってきて、そこに deployed タグを付けて origin に送る */
function deploy(deployer: string) {
  git(deployer, "pull", "-q", "--ff-only", "origin", "main");
  git(deployer, "tag", "deployed");
  git(deployer, "push", "-q", "origin", "refs/tags/deployed");
}

const pending = (dir: string) => spawnSync("node", [PENDING], { cwd: dir, encoding: "utf8" });

test("deployed タグが無ければ、まだ分からないと出す", (t) => {
  const { work, cleanup } = repos();
  t.after(cleanup);
  commit(work, "src/a.ts", "src を変える");
  const r = pending(work);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /まだ分かりません（次のデプロイの後から分かります）/);
});

test("タグから origin/main までに、本番に出るファイルの変更が無ければ、デプロイするものは無いと出す", (t) => {
  const { work, deployer, cleanup } = repos();
  t.after(cleanup);
  commit(work, "src/a.ts", "デプロイ済みの src の変更");
  deploy(deployer);
  commit(work, "docs/a.md", "文書だけを変える");
  commit(work, "srcx/a.ts", "名前が src で始まる別のディレクトリを変える");
  const r = pending(work);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /デプロイするものはありません/);
  assert.doesNotMatch(r.stdout, /文書だけを変える|別のディレクトリ|デプロイ済みの src/);
});

test("タグから origin/main までに、本番に出るファイルの変更があれば、そのコミットだけを出す（origin/main は取ってくる）", (t) => {
  const { work, deployer, cleanup } = repos();
  t.after(cleanup);
  commit(work, "src/a.ts", "デプロイ済みの src の変更");
  deploy(deployer);
  commit(work, "docs/a.md", "文書だけを変える");
  commit(work, "src/b.ts", "src を変える");
  commit(work, "app.jsonc", "設定を変える");
  commit(work, "deps.lock", "依存を更新する");
  // 確かめる側の origin/main が古くても、origin の main までを見る
  git(work, "update-ref", "refs/remotes/origin/main", "HEAD~3");
  const r = pending(work);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /src を変える/);
  assert.match(r.stdout, /設定を変える/);
  assert.match(r.stdout, /依存を更新する/);
  assert.doesNotMatch(r.stdout, /文書だけを変える|デプロイ済み|デプロイするものはありません/);
});

test("タグのコミットが origin/main に入っていなければ（main 以外からデプロイした）、本番と main が違うと出す", (t) => {
  const { work, deployer, cleanup } = repos();
  t.after(cleanup);
  // デプロイする側で、main に入れていないコミットからデプロイしてタグを付ける
  git(deployer, "pull", "-q", "--ff-only", "origin", "main");
  mkdirSync(join(deployer, "src"), { recursive: true });
  writeFileSync(join(deployer, "src/hotfix.ts"), "main に入れていない直し\n");
  git(deployer, "add", "src/hotfix.ts");
  git(deployer, "commit", "-q", "-m", "main に入れていない直し");
  git(deployer, "tag", "deployed");
  git(deployer, "push", "-q", "origin", "refs/tags/deployed");
  commit(work, "docs/a.md", "文書だけを変える");
  const r = pending(work);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /origin\/main に入っていません/);
  assert.doesNotMatch(r.stdout, /デプロイするものはありません/);
});

test("kit.config.json に本番に出るファイル（deployPaths）が無ければ、分からないと出して止まる", (t) => {
  const { work, deployer, cleanup } = repos(null);
  t.after(cleanup);
  deploy(deployer);
  const r = pending(work);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /deployPaths/);
});

test("マージ後は監査した SHA のデプロイ要否だけを報告し、タグ無しや main の進行は未完了にする", (t) => {
  const { work, deployer, cleanup } = repos();
  t.after(cleanup);
  const sha = git(work, "rev-parse", "HEAD").trim();
  const report = () => spawnSync("node", [PENDING, sha], { cwd: work, encoding: "utf8" });
  assert.equal(report().status, 1);
  deploy(deployer);
  assert.equal(report().status, 0);
  commit(work, "src/app.ts", "後続の変更");
  const stale = report();
  assert.equal(stale.status, 1);
  assert.doesNotMatch(stale.stdout, /デプロイが要ります|デプロイするものはありません/);
});

test("両方のブランチがあるときは既定の master の変更だけを数える", (t) => {
  const { work, deployer, cleanup } = repos();
  t.after(cleanup);
  deploy(deployer);
  git(work, "push", "origin", "HEAD:refs/heads/master");
  commit(work, "src/a.ts", "別のブランチ");
  const origin = git(work, "remote", "get-url", "origin").trim();
  git(work, "--git-dir", origin, "symbolic-ref", "HEAD", "refs/heads/master");
  git(work, "remote", "set-head", "origin", "master");
  const result = pending(work);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /デプロイするものはありません/);
  assert.doesNotMatch(result.stdout, /別のブランチ/);
});
