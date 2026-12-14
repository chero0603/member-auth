// 開発の仕組みをほかのプロジェクトへ書き出すときの判定（kit/export.mjs が使う）。持ち出すファイルの一覧（kit/manifest.json）の
// 形、写すファイルの選び方、Issue のテンプレートの Project の書き換え、権限とフックの規則が足りているか、ファイルの違いの出し方
import { isRecord } from "./config.ts";

/** 書き出すときに、コピー先に無ければ作るファイル（コピー先のパス → 元のファイルのパスか、JSON の中身） */
type Create = Record<string, string | Record<string, unknown>>;
/**
 * 中核か、1 つのプリセット。files はリポジトリの直下からのパス（/ で終わるものはディレクトリ）。settings は、コピー先の
 * .claude/settings.json に入れる権限とフックの規則のファイル（中核とプリセットのものを足し合わせる）
 */
type Part = { files: string[]; create: Create; settings?: string };
/** kit/manifest.json の中身 */
export type Manifest = { core: Part; presets: Record<string, Part & { description: string }> };

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
const isCreate = (v: unknown): v is Create => isRecord(v) && Object.values(v).every((s) => isText(s) || isRecord(s));

/** kit/manifest.json を確かめる。形が正しければ manifest、違えば形の違う項目の名前（problems） */
export function parseManifest(raw: unknown): { manifest: Manifest } | { problems: string[] } {
  const problems: string[] = [];
  const part = (path: string, value: unknown): Part => {
    const entry = isRecord(value) ? value : {};
    const files = entry["files"];
    const create = entry["create"] ?? {};
    const settings = entry["settings"];
    if (!isTexts(files)) problems.push(`${path}.files（1 つ以上のパスの配列）`);
    if (!isCreate(create)) problems.push(`${path}.create（パスから、元のファイルのパスか JSON の中身への対応）`);
    if (settings !== undefined && !isText(settings)) problems.push(`${path}.settings（ファイルのパス）`);
    return {
      files: isTexts(files) ? files : [],
      create: isCreate(create) ? create : {},
      ...(isText(settings) ? { settings } : {}),
    };
  };
  const root = isRecord(raw) ? raw : {};
  const core = part("core", root["core"]);
  const presets: Manifest["presets"] = {};
  const rawPresets = root["presets"];
  if (!isRecord(rawPresets)) problems.push("presets（名前からプリセットへの対応）");
  for (const [name, value] of Object.entries(isRecord(rawPresets) ? rawPresets : {})) {
    const description = isRecord(value) ? value["description"] : undefined;
    if (!isText(description)) problems.push(`presets.${name}.description（文字列）`);
    presets[name] = { ...part(`presets.${name}`, value), description: isText(description) ? description : "" };
  }
  return problems.length ? { problems } : { manifest: { core, presets } };
}

/** file が entry（/ で終わればディレクトリ）に入るか */
const under = (entry: string, file: string) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry);
const inAny = (entries: string[], file: string) => entries.some((e) => under(e, file));

/**
 * 写すファイル（並べ替えたもの）。listed（リポジトリのファイル）のうち、中核の一覧に入り、どのプリセットの一覧にも入らない
 * ものと、選んだプリセットの一覧に入るもの。プリセットに書いたファイルは、中核のディレクトリの中にあっても中核に入れない
 */
export function exportedFiles(manifest: Manifest, presets: string[], listed: string[]): string[] {
  const allPresets = Object.values(manifest.presets).flatMap((p) => p.files);
  const chosen = presets.flatMap((name) => manifest.presets[name]?.files ?? []);
  return listed
    .filter((f) => (inAny(manifest.core.files, f) && !inAny(allPresets, f)) || inAny(chosen, f))
    .sort((a, b) => a.localeCompare(b));
}

/** コピー先に無ければ作るファイル。プリセットのものが中核の同じパスのものに勝つ */
export function createdFiles(manifest: Manifest, presets: string[]): Create {
  const created: Create = { ...manifest.core.create };
  for (const name of presets) Object.assign(created, manifest.presets[name]?.create);
  return created;
}

/**
 * Issue のテンプレート（.github/ISSUE_TEMPLATE/ の YAML）の projects を、コピー先の Project にする。
 * コピー先の Project が分からなければ（kit.config.json がまだひな形のとき）、その行を消す（このリポジトリの Project を写さない）
 */
export function issueTemplateProject(text: string, project: { owner: string; number: number } | null): string {
  return text.replace(/^projects:.*\n/m, project ? `projects: ["${project.owner}/${project.number}"]\n` : "");
}

/**
 * コピー先の .kit-version。1 行目は写した元のコミット（元に未コミットの変更があれば -dirty を付ける）、2 行目は選んだ
 * プリセット（presets: の後ろに、空白で区切った名前。選ばなければ空）。presets の行の無い古い形では presets が null。
 * 3 行目は、写した元のリポジトリ（source: の後ろに、GitHub の「owner/名前」）。コピー先の審査が、元の版と同じファイルを
 * 見分けるのに使う（kit/upstream.ts）。行の無い古い形と、元の名前を読めなかったときは source が null。
 * その後ろは、--update で今の版を書けていないファイル（unwritten: の後ろに、コピー先の中身の元の版のコミットとパス。
 * 無ければ行も無い。--update が途中で止まると、書いた後のファイルも残る）。unwritten は、パスからコミットへの対応
 */
export type KitVersion = {
  version: string;
  commit: string;
  presets: string[] | null;
  source: string | null;
  unwritten: Map<string, string>;
};

/** .kit-version を読む。1 行目がコミットの形でなければ null */
export function parseKitVersion(text: string): KitVersion | null {
  const [first = "", ...rest] = text.split("\n");
  const version = first.trim();
  const commit = /^([0-9a-f]{40})(?:-dirty)?$/.exec(version)?.[1];
  if (commit === undefined) return null;
  const line = rest.find((l) => l.startsWith("presets:"));
  const presets = line === undefined ? null : line.slice("presets:".length).split(/\s+/).filter(Boolean);
  const source = /^source: ([\w.-]+\/[\w.-]+)\s*$/m.exec(text)?.[1] ?? null;
  const lines = text.matchAll(/^unwritten: ([0-9a-f]{40}) (.*\S)/gm);
  const unwritten = new Map([...lines].map(([, at = "", file = ""]) => [file, at]));
  return { version, commit, presets, source, unwritten };
}

/** .kit-version の中身（version は 1 行目） */
export const formatKitVersion = (
  version: string,
  presets: string[],
  unwritten: Map<string, string>,
  source: string | null = null,
): string =>
  [
    version,
    `presets:${presets.map((name) => ` ${name}`).join("")}`,
    ...(source === null ? [] : [`source: ${source}`]),
    ...[...unwritten].map(([file, commit]) => `unwritten: ${commit} ${file}`),
    "",
  ].join("\n");

/**
 * git の remote の URL（https・ssh の URL か、scp の形の「ホスト:owner/名前」。ホストは ssh の設定の別名でもよい）から、
 * GitHub の「owner/名前」。読めなければ（ローカルのパスなど）null
 */
export const repoFromUrl = (url: string): string | null =>
  /^(?:\w+:\/\/[^/]+\/|[^/\s:]+:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1] ?? null;

/** 権限とフックの規則のファイル（中核と、選んだプリセットのもの。足し合わせる順） */
export const settingsFiles = (manifest: Manifest, presets: string[]): string[] =>
  [manifest.core.settings, ...presets.map((name) => manifest.presets[name]?.settings)].filter(isText);

/**
 * 権限とフックの規則を足し合わせる（コピー先の .claude/settings.json の中身）。enabledPlugins は後のものが勝ち、
 * permissions の一覧は重ならないようにつなぎ、フックはイベントごとにつなぐ
 */
export function mergeSettings(parts: unknown[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const record = (key: string, from: Record<string, unknown> = merged): Record<string, unknown> => {
    const value = from[key];
    return isRecord(value) ? value : {};
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  for (const part of parts.filter(isRecord)) {
    for (const [key, value] of Object.entries(part)) {
      if (key === "enabledPlugins") merged[key] = { ...record(key), ...record(key, part) };
      else if (key === "permissions" || key === "hooks") {
        const into = { ...record(key) };
        for (const [name, entries] of Object.entries(record(key, part))) {
          const joined = [...list(into[name]), ...list(entries)];
          into[name] = key === "permissions" ? [...new Set(joined)] : joined;
        }
        merged[key] = into;
      } else merged[key] = value;
    }
  }
  return merged;
}

/** フックを比べるときの値（コマンドのフックはコマンド、ほか（prompt の形など）は中身の JSON） */
const hookKey = (hook: unknown) => {
  const command = isRecord(hook) ? hook["command"] : undefined;
  return isText(command) ? command : JSON.stringify(hook);
};

/** 権限とフックの規則を、比べられる 1 行ずつの文字列にする（enabledPlugins・permissions の一覧・フックのコマンド） */
const rules = (settings: unknown): string[] => {
  const root = isRecord(settings) ? settings : {};
  const section = (name: string) => {
    const value = root[name];
    return isRecord(value) ? value : {};
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return [
    ...Object.entries(section("enabledPlugins")).map(([name, on]) => `enabledPlugins.${name}: ${String(on)}`),
    ...Object.entries(section("permissions")).flatMap(([kind, entries]) =>
      list(entries).map((e) => `permissions.${kind}: ${String(e)}`),
    ),
    ...Object.entries(section("hooks")).flatMap(([event, groups]) =>
      list(groups).flatMap((group) => {
        const g = isRecord(group) ? group : {};
        const matcher = g["matcher"];
        const at = isText(matcher) ? `hooks.${event}（${matcher}）` : `hooks.${event}`;
        return list(g["hooks"]).map((h) => `${at}: ${hookKey(h)}`);
      }),
    ),
  ];
};

/** core（kit/settings.core.json）の規則のうち、settings（.claude/settings.json）に無いもの */
export function missingSettings(core: unknown, settings: unknown): string[] {
  const have = new Set(rules(settings));
  return rules(core).filter((rule) => !have.has(rule));
}

/** フックのまとまり（matcher と、フックの一覧） */
type HookGroup = Record<string, unknown> & { hooks: unknown[] };
const isHookGroup = (v: unknown): v is HookGroup => isRecord(v) && Array.isArray(v["hooks"]);
const matcherOf = (group: Record<string, unknown>) => {
  const matcher = group["matcher"];
  return isText(matcher) ? matcher : "";
};
/**
 * settings（コピー先にすでにある .claude/settings.json）に、core（中核と選んだプリセットの規則）のうち足りないものだけを
 * 足したもの。既存の規則と値は残す: enabledPlugins は無い名前だけを足し、permissions は種類ごとの一覧の後ろに、フックは
 * 同じイベントと matcher のまとまりの後ろに（無ければまとまりごと）足す。既存の欄や一覧が形の違う値（オブジェクトや一覧で
 * ない）なら、そこには足さない（足りない規則として残る）
 */
export function addSettings(settings: Record<string, unknown>, core: unknown): Record<string, unknown> {
  const from = isRecord(core) ? core : {};
  const section = (root: Record<string, unknown>, name: string) => {
    const value = root[name];
    return isRecord(value) ? value : {};
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  /** 既存の値 v に足してよいか（無いか、形 is のとおり） */
  const open = (v: unknown, is: (v: unknown) => boolean) => v === undefined || is(v);
  const result = { ...settings };

  if (open(settings["enabledPlugins"], isRecord)) {
    const plugins = { ...section(settings, "enabledPlugins") };
    for (const [name, on] of Object.entries(section(from, "enabledPlugins")))
      if (!(name in plugins)) plugins[name] = on;
    if (Object.keys(plugins).length) result["enabledPlugins"] = plugins;
  }

  if (open(settings["permissions"], isRecord)) {
    const permissions = { ...section(settings, "permissions") };
    for (const [kind, entries] of Object.entries(section(from, "permissions"))) {
      if (!Array.isArray(entries) || !open(permissions[kind], Array.isArray)) continue;
      const have = list(permissions[kind]);
      permissions[kind] = [...have, ...new Set(entries.filter((e) => !have.includes(e)))];
    }
    if (Object.keys(permissions).length) result["permissions"] = permissions;
  }

  if (open(settings["hooks"], isRecord)) {
    const hooks = { ...section(settings, "hooks") };
    for (const [event, groups] of Object.entries(section(from, "hooks"))) {
      if (!open(hooks[event], Array.isArray)) continue;
      // 元の settings を変えないように、まとまりを写してから足す
      const into = list(hooks[event]).map((g) => (isHookGroup(g) ? { ...g, hooks: [...g.hooks] } : g));
      for (const group of list(groups).filter(isHookGroup)) {
        const same = (g: unknown): g is HookGroup => isHookGroup(g) && matcherOf(g) === matcherOf(group);
        for (const hook of group.hooks) {
          if (into.filter(same).some((g) => g.hooks.some((h) => hookKey(h) === hookKey(hook)))) continue;
          const target = into.find(same);
          if (target) target.hooks.push(hook);
          else into.push({ ...group, hooks: [hook] });
        }
      }
      hooks[event] = into;
    }
    if (Object.keys(hooks).length) result["hooks"] = hooks;
  }
  return result;
}

/** a から b への行の並び（0: 両方、-1: a にだけある、1: b にだけある）。最長共通部分列で求める */
function lineOps(a: string[], b: string[]): [op: -1 | 0 | 1, text: string][] {
  // common[i][j]: a[i..] と b[j..] の最長共通部分列の長さ
  const common = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0));
  const at = (i: number, j: number) => common[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    const row = common[i] ?? [];
    for (let j = b.length - 1; j >= 0; j--)
      row[j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  }
  const ops: [op: -1 | 0 | 1, text: string][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const x = a[i];
    const y = b[j];
    if (x !== undefined && x === y) {
      ops.push([0, x]);
      i++;
      j++;
    } else if (x !== undefined && (y === undefined || at(i + 1, j) >= at(i, j + 1))) {
      ops.push([-1, x]);
      i++;
    } else {
      ops.push([1, y ?? ""]);
      j++;
    }
  }
  return ops;
}

/**
 * target（コピー先）から source（元）への違い。違う行の前後 context 行を添え、コピー先にだけある行に -、元にだけある行に + を
 * 付ける。まとまりの見出しは、コピー先の行の番号。同じなら空の文字列
 */
export function lineDiff(target: string, source: string, context = 2): string {
  const lines = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));
  const ops = lineOps(lines(target), lines(source));
  const changed = ops.map(([op]) => op !== 0);
  if (!changed.includes(true)) return "";
  const shown = ops.map((_, i) => changed.slice(Math.max(0, i - context), i + context + 1).includes(true));
  let out = "";
  // 次に出す行の、コピー先での番号
  let line = 1;
  ops.forEach(([op, text], i) => {
    if (shown[i]) {
      if (!shown[i - 1]) out += `@@ ${line} 行目から @@\n`;
      out += `${op === 0 ? " " : op === -1 ? "-" : "+"}${text}\n`;
    }
    if (op !== 1) line++;
  });
  return out;
}
