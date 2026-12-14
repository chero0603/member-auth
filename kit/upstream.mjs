// 書き出した先（コピー先）の PR が変えたファイルを、元のリポジトリ（GitHub）の版と比べ、審査から外してよいものを返す
// （kit/review-input.mjs が使う。ファイルごとの判定は kit/upstream.ts）。
// - 元のリポジトリの名前は、origin/main の .kit-version の記録から読む。PR の記録が違えば比べない（PR が偽の元を指せないように）
// - 比べる中身は、PR の .kit-version のコミットのものを、元のリポジトリから読む。そのコミットが、元の main に入っていて（元で
//   審査してマージした版）、main の .kit-version の版か、その後の版のときだけ（前の版に戻すと、直した守りも戻る）
// - どこかで確かめられなければ（記録が無い、gh の失敗、想定外の形など）、1 つも外さずに理由を返す
import { execFileSync } from "node:child_process";
import { formatKitVersion, parseKitVersion, parseManifest } from "./export.ts";
import { githubTree, JUDGES, localTree, sameFiles } from "./upstream.ts";

const options = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] };
const git = (...args) => execFileSync("git", args, options);
const short = (commit) => commit.slice(0, 7);

/** ref の .kit-version の記録。無いか、書き出し（kit/export.mjs）が書く形のとおりでなければ null */
const recordAt = (ref) => {
  let text;
  try {
    text = git("show", `${ref}:.kit-version`);
  } catch {
    return null;
  }
  const record = parseKitVersion(text);
  if (!record?.presets) return null;
  const { version, presets, unwritten, source } = record;
  return formatKitVersion(version, presets, unwritten, source) === text ? record : null;
};

function compare(changed) {
  const base = recordAt("origin/main");
  if (!base?.source) throw new Error("main の .kit-version に、元のリポジトリの記録（source:）が無い");
  const { source } = base;
  const record = recordAt("HEAD");
  if (!record) throw new Error("この PR の .kit-version が無いか、書き出しが書く形でない");
  if (record.source !== source) throw new Error("この PR が、元のリポジトリの記録を変えている");

  const odd = () => new Error(`元のリポジトリ（${source}）から読んだ答えが、想定した形でない`);
  const api = (path) => {
    let text;
    try {
      text = execFileSync("gh", ["api", `repos/${source}/${path}`], options);
    } catch (e) {
      const why = (e.stderr || e.message).trim().split("\n")[0];
      throw new Error(`元のリポジトリ（${source}）を読めない。${why}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw odd();
    }
  };
  const sha = (value) => {
    if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) throw odd();
    return value;
  };
  /** a が b に入っている（b の祖先か、同じ）か */
  const contains = (b, a) => sha(api(`compare/${a}...${b}`)?.merge_base_commit?.sha) === a;
  const treeAt = (commit) => {
    const tree = githubTree(api(`git/trees/${commit}?recursive=1`));
    if (!tree) throw odd();
    return tree;
  };

  if (!contains(sha(api("git/ref/heads/main")?.object?.sha), record.commit))
    throw new Error(`PR の版（${short(record.commit)}）が、元のリポジトリ（${source}）の main に入っていない`);
  if (!contains(record.commit, base.commit))
    throw new Error(`PR の版（${short(record.commit)}）が、main の版（${short(base.commit)}）より後のものでない`);

  const upstream = treeAt(record.commit);
  const manifest = (() => {
    const blob = api(`git/blobs/${sha(upstream.get("kit/manifest.json")?.split(" ")[2])}`);
    let parsed;
    try {
      parsed = parseManifest(JSON.parse(Buffer.from(blob.content, "base64").toString("utf8")));
    } catch {
      throw odd();
    }
    if ("problems" in parsed) throw odd();
    return parsed.manifest;
  })();
  const treeOf = (ref) => localTree(git("ls-tree", "-r", "-z", "--full-tree", ref));
  const same = sameFiles(changed, record, manifest, {
    head: treeOf("HEAD"),
    upstream,
    main: treeOf("origin/main"),
    base: treeAt(base.commit),
  });
  const judges = changed.filter((file) => JUDGES.includes(file) && !same.includes(file));
  if (judges.length)
    throw new Error(`見分けるスクリプト（${judges.join("、")}）を、元の版と違うものに変えている。全部を審査する`);
  if (!same.length) throw new Error("変えたファイルに、元の版と同じものが無い");
  return { same, source, commit: record.commit, base: base.commit };
}

/**
 * changed（PR が変えたファイル）のうち、審査から外してよいもの（same）と、比べた元のリポジトリ（source）と版（commit。base は
 * main の版）。1 つも外さないときは same が空で、理由（reason）を付ける。origin/main を取ってきてから呼ぶ
 */
export function upstreamFiles(changed) {
  try {
    return compare(changed);
  } catch (e) {
    return { same: [], reason: e.message };
  }
}
