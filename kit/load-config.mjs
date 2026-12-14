// kit.config.json を読み、形を確かめて返す（kit/ のスクリプトとフックが使う）。形の判定は kit/config.ts。
// 足りない項目や形の違う項目があれば、その名前を出して止まる
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseKitConfig } from "./config.ts";
import { ALLOWED_FILE, parseAllowed } from "./mutation.ts";

/** root（リポジトリの直下）の kit.config.json。読めないか形が違えば例外 */
export function loadConfig(root = process.cwd()) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(join(root, "kit.config.json"), "utf8"));
  } catch (e) {
    throw new Error(`kit.config.json を読めません（${e.message}）。リポジトリの直下に置いてください`);
  }
  const parsed = parseKitConfig(raw);
  if ("problems" in parsed) {
    throw new Error(`kit.config.json の次の項目が無いか、形が違います: ${parsed.problems.join("、")}`);
  }
  return parsed.config;
}

/** root の、残してよい生き残りの記録（kit/mutation.ts）。ファイルが無ければ空。読めないか形が違えば例外 */
export function loadAllowed(root = process.cwd()) {
  const path = join(root, ALLOWED_FILE);
  return existsSync(path) ? parseAllowed(JSON.parse(readFileSync(path, "utf8"))) : [];
}

/** このリポジトリの「owner/名前」（gh repo view）。読めなければ例外 */
export function repoName(root = process.cwd()) {
  const r = spawnSync("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], {
    cwd: root,
    encoding: "utf8",
  });
  const name = (r.stdout ?? "").trim();
  if (r.status !== 0 || !/^[\w.-]+\/[\w.-]+$/.test(name)) {
    throw new Error(`リポジトリの名前を gh repo view で読めません（${(r.stderr ?? "").trim()}）`);
  }
  return name;
}
