// ブランチの存在からは推測しない。Git の HEAD と GitHub の既定が食い違えば操作を中止する。
import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";

function read(command, ...args) {
  const r = spawnSync(command, args, { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

function checked(name) {
  if (name !== "main" && name !== "master") throw new Error("既定ブランチ（main / master）を確認できません。");
  return name;
}

function cached() {
  const ref = read("git", "symbolic-ref", "-q", "refs/remotes/origin/HEAD");
  return ref === null ? null : checked(/^refs\/remotes\/origin\/(.+)$/.exec(ref)?.[1]);
}

// Actions の監査は checkout の認証を残さない。GitHub の情報と、取得済みの HEAD があれば照合する。
export function githubBranch() {
  const name = checked(read("gh", "repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"));
  const local = cached();
  if (local && local !== name) throw new Error("origin/HEAD と GitHub の既定ブランチが一致しません。");
  return name;
}

export function defaultBranch() {
  const output = read("git", "ls-remote", "--symref", "origin", "HEAD");
  const name = checked(/^ref: refs\/heads\/(main|master)\tHEAD$/m.exec(output ?? "")?.[1]);
  const local = cached();
  if (local && local !== name)
    throw new Error("origin/HEAD がリモートの既定と一致しません。git remote set-head origin -a で更新してください。");
  const url = read("git", "remote", "get-url", "origin");
  if (!url) throw new Error("origin を確認できません。");
  if (!isAbsolute(url) && !url.startsWith("file:") && !url.startsWith(".") && githubBranch() !== name)
    throw new Error("Git と GitHub の既定ブランチが一致しません。");
  return name;
}

// オフラインで動かす処理用（今は再現テストの実行。最初の本番デプロイのあとに戻す、当て済みのマイグレーションの検査も使う）。手元では取得済みの origin/HEAD だけを見て、ネットを使わない。古い origin/HEAD は、
// マージに要る local-test（kit/verify.mjs の defaultBranch()）と CI がリモートと照合して止める。
export function localBranch() {
  // CI と隔離環境の使い捨ての複製にだけ、取得時に照合した参照がある。
  const checkout = read("git", "symbolic-ref", "-q", "refs/kit/checkout");
  if (!checkout) return cached() ?? defaultBranch();
  const name = checked(cached());
  if (checkout !== `refs/remotes/origin/${name}`) throw new Error("取得時の既定と origin/HEAD が一致しません。");
  return name;
}

if (import.meta.main) console.log(defaultBranch());
