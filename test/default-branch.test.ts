// 既定ブランチの照合（kit/default-branch.mjs）。食い違えば、マージに要る確かめ（kit/verify.mjs）も始めない
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/** 手元の origin/HEAD が、リモートの既定（main）と違う master を指すリポジトリ */
function staleRepo() {
  const dir = mkdtempSync(join(tmpdir(), "verify-gate-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
      cwd: dir,
      stdio: "ignore",
    });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "init");
  const origin = join(dir, ".git", "remote.git");
  git("clone", "-q", "--bare", dir, origin);
  git("remote", "add", "origin", origin);
  git("fetch", "-q", "origin");
  git("update-ref", "refs/remotes/origin/master", "HEAD");
  git("remote", "set-head", "origin", "master");
  return { dir, git };
}

test("手元の origin/HEAD がリモートの既定より古いときは、local-test を記録する確かめ（verify.mjs）を始めない", (t) => {
  const { dir } = staleRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["kit.config.json", ".nvmrc"])
    copyFileSync(new URL(`../${name}`, import.meta.url), join(dir, name));
  const verify = fileURLToPath(new URL("../kit/verify.mjs", import.meta.url));
  const result = spawnSync("node", [verify], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /origin\/HEAD がリモートの既定と一致しません/);
});

test("オフラインの照合（localBranch）は、手元では取得済みの値を使い、CI と隔離環境では取得時に照合した既定と食い違えば止める", (t) => {
  const { dir, git } = staleRepo();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const module = new URL("../kit/default-branch.mjs", import.meta.url).href;
  const run = () =>
    spawnSync(
      "node",
      ["--input-type=module", "-e", `console.log((await import(${JSON.stringify(module)})).localBranch())`],
      { cwd: dir, encoding: "utf8" },
    );
  assert.equal(run().stdout.trim(), "master");
  git("symbolic-ref", "refs/kit/checkout", "refs/remotes/origin/main");
  const stopped = run();
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /取得時の既定と origin\/HEAD が一致しません/);
});
