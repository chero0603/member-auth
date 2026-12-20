// kit の導入状態を診断する（読み取りだけ。ファイルは変えない）。書き出した先のリポジトリで node kit/doctor.mjs を実行する。
// 判定と区分は kit/doctor.ts。設定不足か参照切れがあれば 1 で終える
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { diagnose, formatFindings, requiredCount } from "./doctor.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const at = (path) => join(root, ...path.split("/"));

const hooksPath = (() => {
  if (spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: root, stdio: "ignore" }).status !== 0) return null;
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "hooks"], {
    cwd: root,
    encoding: "utf8",
  });
  if (r.status !== 0) return null;
  try {
    return realpathSync.native(r.stdout.replace(/\r?\n$/, "")) === realpathSync.native(at(".githooks"))
      ? ".githooks"
      : null;
  } catch {
    return null;
  }
})();

const executable = (path) => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const findings = diagnose({
  read: (path) => (existsSync(at(path)) && statSync(at(path)).isFile() ? readFileSync(at(path), "utf8") : null),
  exists: (path) => existsSync(at(path)),
  isLink: (path) => lstatSync(at(path), { throwIfNoEntry: false })?.isSymbolicLink() === true,
  hooksPath,
  onPath: (name) => (process.env.PATH ?? "").split(delimiter).some((dir) => dir && executable(join(dir, name))),
});
console.log(`kit の導入状態の診断（${root}。ファイルは変えません）`);
console.log(formatFindings(findings));
process.exit(requiredCount(findings) ? 1 : 0);
