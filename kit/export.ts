// 開発の仕組みをほかのプロジェクトへ書き出すときの判定（kit/export.mjs が使う）。持ち出すファイルの一覧（kit/manifest.json）の
// 形、写すファイルの選び方、Issue のテンプレートの Project の書き換え、.kit-version の形、権限とフックの規則の足し合わせ
import { isRecord } from "./config.ts";

/** 書き出すときに、コピー先に無ければ作るファイル（コピー先のパス → 元のファイルのパスか、JSON の中身） */
type Create = Record<string, string | Record<string, unknown> | unknown[]>;
/**
 * 中核か、1 つのプリセット。files はリポジトリの直下からのパス（/ で終わるものはディレクトリ）。settings は、コピー先の
 * .claude/settings.json に入れる権限とフックの規則のファイル（中核とプリセットのものを足し合わせる）
 */
type Part = { files: string[]; create: Create; settings?: string };
/**
 * プリセット。requires は、一緒に選ぶ必要のあるプリセットの名前。with は、ほかのプリセットの名前から、そのプリセットも選んだ
 * ときだけ写すファイル（node と github の両方で要る .github/dependabot.yml など）
 */
type Preset = Part & { description: string; requires: string[]; with: Record<string, string[]> };
/** kit/manifest.json の中身 */
export type Manifest = { core: Part; presets: Record<string, Preset> };

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
const isCreate = (v: unknown): v is Create =>
  isRecord(v) && Object.values(v).every((s) => isText(s) || isRecord(s) || Array.isArray(s));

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
  const names = isRecord(rawPresets) ? Object.keys(rawPresets) : [];
  for (const [name, value] of Object.entries(isRecord(rawPresets) ? rawPresets : {})) {
    const description = isRecord(value) ? value["description"] : undefined;
    const requires = (isRecord(value) ? value["requires"] : undefined) ?? [];
    if (!isText(description)) problems.push(`presets.${name}.description（文字列）`);
    const known = Array.isArray(requires) && requires.every((r) => isText(r) && r !== name && names.includes(r));
    if (!known) problems.push(`presets.${name}.requires（ほかのプリセットの名前の配列）`);
    const rawWith = (isRecord(value) ? value["with"] : undefined) ?? {};
    const withOk =
      isRecord(rawWith) &&
      Object.entries(rawWith).every(([n, files]) => n !== name && names.includes(n) && isTexts(files));
    if (!withOk) problems.push(`presets.${name}.with（ほかのプリセットの名前から、1 つ以上のパスの配列への対応）`);
    presets[name] = {
      ...part(`presets.${name}`, value),
      description: isText(description) ? description : "",
      requires: known ? requires.filter(isText) : [],
      with: withOk ? Object.fromEntries(Object.entries(rawWith).flatMap(([n, f]) => (isTexts(f) ? [[n, f]] : []))) : {},
    };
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
  const allPresets = Object.values(manifest.presets).flatMap((p) => [...p.files, ...Object.values(p.with).flat()]);
  const chosen = presetEntries(manifest, presets);
  return listed
    .filter((f) => (inAny(manifest.core.files, f) && !inAny(allPresets, f)) || inAny(chosen, f))
    .sort((a, b) => a.localeCompare(b));
}

/** 選んだプリセットの一覧（files と、with のうち相手のプリセットも選んだもの） */
export function presetEntries(manifest: Manifest, presets: string[]): string[] {
  return presets.flatMap((name) => {
    const preset = manifest.presets[name];
    if (!preset) return [];
    return [
      ...preset.files,
      ...Object.entries(preset.with).flatMap(([other, f]) => (presets.includes(other) ? f : [])),
    ];
  });
}

/** presets（選んだプリセット）のうち、requires に書いたプリセットが選ばれていないもの（「名前（要るもの）」の形） */
export function missingRequires(manifest: Manifest, presets: string[]): string[] {
  return presets.flatMap((name) => {
    const lacking = (manifest.presets[name]?.requires ?? []).filter((r) => !presets.includes(r));
    return lacking.length ? [`${name}（${lacking.join("・")}）`] : [];
  });
}

/** 中核と選んだプリセット（manifest に書いた順）の create の、重ねる順の一覧 */
const createLayers = (manifest: Manifest, presets: string[]): Create[] => [
  manifest.core.create,
  ...Object.entries(manifest.presets).flatMap(([name, preset]) => (presets.includes(name) ? [preset.create] : [])),
];

/** コピー先に無ければ作るファイルのパス */
export const createdPaths = (manifest: Manifest, presets: string[]): string[] => [
  ...new Set(createLayers(manifest, presets).flatMap((layer) => Object.keys(layer))),
];

/** JSON として重ねる create の値か（JSON の中身か、.json のファイルのパス） */
const isJsonSource = (source: Create[string]) => typeof source !== "string" || source.endsWith(".json");
/** JSON の文字列を読む（読めなければ undefined） */
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/**
 * base に over を重ねた JSON。オブジェクトは名前ごとに再帰して合わせ、文字列の配列は合わせて重なりを除く（securityReviewPaths の
 * ように、中核とプリセットがそれぞれ対象を足す一覧のため）。ほかの値（配列を含む）は over のもので置き換える
 */
function overlayJson(base: unknown, over: unknown): unknown {
  if (isRecord(base) && isRecord(over)) {
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(over))
      merged[key] = Object.hasOwn(base, key) ? overlayJson(base[key], value) : value;
    return merged;
  }
  if (isStrings(base) && isStrings(over)) return [...new Set([...base, ...over])];
  return over;
}

/**
 * JSON の文字列（末尾に改行）。整形（biome の既定）と同じく、空でないオブジェクトは 1 項目ずつ改行し、配列は width の幅に収まれば
 * 1 行に、収まらなければ 1 要素ずつ改行する
 */
function formatJson(value: unknown, width = 120): string {
  /** i 番目の後ろに付く , の幅 */
  const comma = (i: number, list: unknown[]) => (i < list.length - 1 ? 1 : 0);
  /** v の JSON。indent は v の行の字下げ、extra は、v の前と後ろ（, ）にある文字の数（1 行に収まるかを見る） */
  const format = (v: unknown, indent: string, extra: number): string => {
    const inner = `${indent}  `;
    if (isRecord(v)) {
      const entries = Object.entries(v);
      if (!entries.length) return "{}";
      const lines = entries.map(([key, item], i) => {
        const head = `${inner}${JSON.stringify(key)}: `;
        return `${head}${format(item, inner, head.length + comma(i, entries))}`;
      });
      return `{\n${lines.join(",\n")}\n${indent}}`;
    }
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      const flat = v.every((item) => !isRecord(item) && !Array.isArray(item))
        ? `[${v.map((item) => JSON.stringify(item)).join(", ")}]`
        : null;
      if (flat !== null && extra + flat.length <= width) return flat;
      const lines = v.map((item, i) => `${inner}${format(item, inner, inner.length + comma(i, v))}`);
      return `[\n${lines.join(",\n")}\n${indent}]`;
    }
    return JSON.stringify(v);
  };
  return `${format(value, "", 0)}\n`;
}

/**
 * コピー先に無ければ作るファイルの中身（コピー先のパス → 中身。読めないものは null）。中核、選んだプリセットの順に重ねる:
 * JSON（中身か .json のファイル）は overlayJson で合わせ、ほか（Markdown など）は後のものでファイルごと置き換える。
 * 1 つだけのファイルのパスのものは、そのファイルの中身のまま（ひな形の整形を残す）。read は元のファイルの中身（無ければ null）
 */
export function createdFiles(
  manifest: Manifest,
  presets: string[],
  read: (file: string) => string | null,
): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  for (const path of createdPaths(manifest, presets)) {
    const sources = createLayers(manifest, presets).flatMap((layer) => {
      const source = layer[path];
      return source === undefined ? [] : [source];
    });
    const last = sources.at(-1);
    if (last === undefined) continue;
    if (sources.length === 1 && typeof last === "string") {
      result[path] = read(last);
      continue;
    }
    if (!isJsonSource(last)) {
      result[path] = typeof last === "string" ? read(last) : formatJson(last);
      continue;
    }
    const values = sources.filter(isJsonSource).map((source) => {
      if (typeof source !== "string") return source;
      const text = read(source);
      return text === null ? undefined : parseJson(text);
    });
    result[path] = values.includes(undefined) ? null : formatJson(values.reduce(overlayJson));
  }
  return result;
}

/** GitHub の Project（owner はユーザーか organization） */
export type Project = { owner: string; number: number };

/**
 * Issue のテンプレート（.github/ISSUE_TEMPLATE/ の YAML）の projects を、コピー先の Project にする。
 * コピー先の Project が分からなければ（kit.config.json がまだひな形のとき）、その行を消す（このリポジトリの Project を写さない）
 */
export function issueTemplateProject(text: string, project: Project | null): string {
  return text.replace(/^projects:.*\n/m, project ? `projects: ["${project.owner}/${project.number}"]\n` : "");
}

/**
 * コピー先の Issue のテンプレート text に、書き出しが入れた Project（行が無ければ null）。書き出しが書く形（Project を 1 つだけ）
 * でなければ、コピー先で書き換えたもの（edited）
 */
export function exportedProject(text: string): Project | null | "edited" {
  const line = /^projects:.*$/m.exec(text)?.[0];
  if (line === undefined) return null;
  const [, owner, number] = /^projects: \["([A-Za-z0-9-]+)\/([1-9][0-9]*)"\]\s*$/.exec(line) ?? [];
  return owner === undefined ? "edited" : { owner, number: Number(number) };
}

/**
 * コピー先の .kit-version。1 行目は写した元のコミット（元に未コミットの変更があれば -dirty を付ける）、2 行目は選んだ
 * プリセット（presets: の後ろに、空白で区切った名前。選ばなければ空）。presets の行の無い古い形では presets が null
 */
export type KitVersion = { version: string; commit: string; presets: string[] | null };

/** .kit-version を読む。1 行目がコミットの形でなければ null */
export function parseKitVersion(text: string): KitVersion | null {
  const [first = "", ...rest] = text.split("\n");
  const version = first.trim();
  const commit = /^([0-9a-f]{40})(?:-dirty)?$/.exec(version)?.[1];
  if (commit === undefined) return null;
  const line = rest.find((l) => l.startsWith("presets:"));
  return { version, commit, presets: line?.slice("presets:".length).split(/\s+/).filter(Boolean) ?? null };
}

/** .kit-version の中身（version は 1 行目） */
export const formatKitVersion = (version: string, presets: string[]): string =>
  `${version}\npresets:${presets.map((name) => ` ${name}`).join("")}\n`;

/** kit.config.json の securityReviewPaths（文字列の配列でなければ空。文字列でない要素は除く） */
const reviewPathsOf = (config: unknown): string[] => {
  const paths = isRecord(config) ? config["securityReviewPaths"] : undefined;
  return Array.isArray(paths) ? paths.filter(isText) : [];
};

/**
 * 前の版（before）から今の版（after）の kit.config.json のひな形で足された securityReviewPaths のうち、コピー先の kit.config.json
 * （dest）に無いもの。前の版のひな形にもあったパスは、コピー先で外していても挙げない（コピー先が決めたこととして残す）
 */
export function addedReviewPaths(before: unknown, after: unknown, dest: unknown): string[] {
  const known = new Set([...reviewPathsOf(before), ...reviewPathsOf(dest)]);
  return reviewPathsOf(after).filter((path) => !known.has(path));
}

/** 権限とフックの規則のファイル（中核と、選んだプリセットのもの。足し合わせる順） */
export const settingsFiles = (manifest: Manifest, presets: string[]): string[] =>
  [manifest.core.settings, ...presets.map((name) => manifest.presets[name]?.settings)].filter(isText);

/** 中身（JSON の文字列）が呼ぶ .claude/hooks/ のスクリプトのパス */
const hookScriptsIn = (text: string) => text.match(/\.claude\/hooks\/[\w-]+\.mjs/g) ?? [];

/** kit.config.json（config）の omit（移植先が kit から外したもの。無いか形が違えば空。文字列でない要素は除く） */
export const omitOf = (config: unknown): string[] => {
  const omit = isRecord(config) ? config["omit"] : undefined;
  return Array.isArray(omit) ? omit.filter(isText) : [];
};

/** file（書き出すファイルのパス）が、omit で外したものか（/ で終わる要素は、その下のファイル全部） */
export const isOmitted = (omit: string[], file: string): boolean => inAny(omit, file);

/**
 * settings（中核と選んだプリセットの規則）から、omit で外したものを除いた規則。外したスクリプト（.claude/hooks/ の）を呼ぶ
 * フック（フックが無くなったまとまりも）と、「permissions.<種類>: <規則>」の形で書いた権限の規則を除く
 */
export function withoutOmitted(settings: unknown, omit: string[]): Record<string, unknown> {
  const root = isRecord(settings) ? settings : {};
  if (!omit.length) return root;
  const result: Record<string, unknown> = { ...root };
  const permissions = root["permissions"];
  if (isRecord(permissions)) {
    result["permissions"] = Object.fromEntries(
      Object.entries(permissions).map(([kind, entries]) => [
        kind,
        Array.isArray(entries) ? entries.filter((e) => !omit.includes(`permissions.${kind}: ${String(e)}`)) : entries,
      ]),
    );
  }
  const hooks = root["hooks"];
  if (isRecord(hooks)) {
    const kept = (hook: unknown) => !hookScriptsIn(JSON.stringify(hook)).some((script) => isOmitted(omit, script));
    const events = Object.entries(hooks).flatMap(([event, groups]): [string, unknown][] => {
      if (!Array.isArray(groups)) return [[event, groups]];
      const list: unknown[] = groups;
      const left = list.flatMap((group): unknown[] => {
        if (!isHookGroup(group)) return [group];
        const inner = group.hooks.filter(kept);
        return inner.length ? [{ ...group, hooks: inner }] : [];
      });
      return left.length ? [[event, left]] : [];
    });
    result["hooks"] = Object.fromEntries(events);
  }
  return result;
}

/**
 * 書き出す .codex/hooks.json（text は元のもの）。settings（中核と選んだプリセットの規則）のフックが呼ばない .claude/hooks/ の
 * スクリプトを呼ぶフックを除く（元のリポジトリだけの言語のリマインダーなどを配らない）。除くものが無いか、JSON として読めなければ
 * text のまま
 */
export function exportedCodexHooks(text: string, settings: unknown): string {
  const allowed = new Set(hookScriptsIn(JSON.stringify(settings)));
  const root = parseJson(text);
  const events = isRecord(root) ? root["hooks"] : undefined;
  if (!isRecord(root) || !isRecord(events)) return text;
  const keep = (hook: unknown) => hookScriptsIn(JSON.stringify(hook)).every((script) => allowed.has(script));
  const hooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups;
      continue;
    }
    const list: unknown[] = groups;
    const kept = list.flatMap((group): unknown[] => {
      if (!isHookGroup(group)) return [group];
      const inner = group.hooks.filter(keep);
      return inner.length ? [{ ...group, hooks: inner }] : [];
    });
    if (kept.length) hooks[event] = kept;
  }
  const result = { ...root, hooks };
  return JSON.stringify(result) === JSON.stringify(root) ? text : formatJson(result);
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
 * settings（コピー先の .claude/settings.json。無ければ空）に、core（中核と選んだプリセットの規則）のうち足りないものだけを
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
