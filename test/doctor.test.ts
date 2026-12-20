// kit の導入状態の診断（kit/doctor.mjs。判定は kit/doctor.ts）。一時的なディレクトリへ書き出して導入を済ませた状態から、
// 1 か所ずつ崩し、設定不足・参照切れ・未対応・実機確認待ちの区分と終了値、前後でファイルが変わらないこと、秘密の値を
// 出さないことを確かめる
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isRecord } from "../kit/config.ts";

// process は Workers の型で any になっているので、使う形を確かめて受け取る（test/codex-review.test.ts と同じ）
const { env, execPath } = z
  .object({
    env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null),
    execPath: z.string(),
  })
  .parse(globalThis.process);

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DUMMY = "dummy-secret-7f3a9c";

/** PATH にある name の実行ファイル（無ければ例外） */
const which = (name: string) => {
  const found = (env["PATH"] ?? "")
    .split(delimiter)
    .map((dir) => join(dir, name))
    .find((path) => existsSync(path));
  if (found === undefined) throw new Error(`${name} が PATH にありません`);
  return found;
};

/** JSON のオブジェクトであることを確かめて返す */
const record = (value: unknown): Record<string, unknown> => {
  assert.ok(isRecord(value));
  return value;
};
/** 配列であることを確かめて返す */
const list = (value: unknown): unknown[] => {
  assert.ok(Array.isArray(value));
  return value;
};

const editJson = (path: string, edit: (value: Record<string, unknown>) => void) => {
  const value = record(JSON.parse(readFileSync(path, "utf8")));
  edit(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

type Setup = { dest: string; bin: string };

/** 書き出して、人が行う導入（kit.config.json を埋める、文書を置く、git のフックを有効にする）を済ませた状態を作る */
const installed = (dir: string, presets = ["node", "github"]): Setup => {
  const dest = join(dir, "project");
  mkdirSync(dest);
  const git = (...args: string[]) => spawnSync("git", args, { cwd: dest, encoding: "utf8" });
  git("init", "-q");
  const args = presets.flatMap((name) => ["--preset", name]);
  const exported = spawnSync("node", [join(ROOT, "kit/export.mjs"), dest, ...args], { encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  const configPath = join(dest, "kit.config.json");
  editJson(configPath, (config) => {
    if (presets.includes("github")) config["project"] = { owner: "example-org", number: 1 };
    record(config["docs"])["rules"] = "docs/rules.md";
  });
  mkdirSync(join(dest, "docs"), { recursive: true });
  writeFileSync(join(dest, "docs/rules.md"), "# 業務ルール\n");
  writeFileSync(join(dest, "AGENTS.md"), "# AGENTS\n");
  for (const name of ["src", "test"]) mkdirSync(join(dest, name));
  git("config", "core.hooksPath", ".githooks");
  // PATH には、git（本物）と、gh・AI エージェントの CLI の代わりだけを置く
  const bin = join(dir, "bin");
  mkdirSync(bin);
  symlinkSync(which("git"), join(bin, "git"));
  for (const name of ["gh", "claude"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  }
  return { dest, bin };
};

/** dir の下の全ファイル（.git を含む）の中身 */
const snapshot = (dir: string) =>
  new Map(
    readdirSync(dir, { recursive: true, encoding: "utf8", withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e): [string, string] => {
        const path = join(e.parentPath, e.name);
        return [path, readFileSync(path, "utf8")];
      }),
  );

/** 区分ごとの項目 */
type Report = { status: number | null; output: string; sections: Record<string, string[]> };

/** コピー先の kit/doctor.mjs を実行し、変更が無いことを確かめて、区分ごとの項目を返す */
const doctor = ({ dest, bin }: Setup, path = bin): Report => {
  const before = snapshot(dest);
  const r = spawnSync(execPath, [join(dest, "kit/doctor.mjs")], {
    cwd: dest,
    encoding: "utf8",
    env: { ...env, PATH: path },
  });
  assert.deepEqual(snapshot(dest), before, "診断の前後でファイルが変わった");
  const output = `${r.stdout}${r.stderr}`;
  const sections: Record<string, string[]> = {};
  let current: string[] | undefined;
  for (const line of r.stdout.split("\n")) {
    const head = /^(設定不足|参照切れ|未対応|実機確認待ち)（/.exec(line)?.[1];
    if (head !== undefined) sections[head] = current = [];
    else if (line.startsWith("  ")) current?.push(line.trim());
    else current = undefined;
  }
  return { status: r.status, output, sections };
};

const withInstalled = (fn: (setup: Setup) => void, presets?: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "kit-doctor-"));
  try {
    fn(installed(dir, presets));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** items のどれかが、words をすべて含むか */
const has = (items: string[] | undefined, ...words: string[]) =>
  (items ?? []).some((item) => words.every((w) => item.includes(w)));

test("同じフックの相対・絶対指定を認め、別の場所は拒否する", () => {
  withInstalled((setup) => {
    for (const [path, expected] of [
      ["./.githooks/", 0],
      ["frontend/../.githooks", 1],
      ["docs/../.githooks", 0],
      [join(setup.dest, ".githooks"), 0],
      [join(setup.dest, ".git", "hooks"), 1],
    ] as const) {
      const r = spawnSync("git", ["config", "core.hooksPath", path], { cwd: setup.dest });
      assert.equal(r.status, 0);
      const report = doctor(setup);
      assert.equal(report.status, expected, report.output);
    }
  });
});

test("導入を済ませた状態では必須の不足が無く 0 で終え、人が確かめる項目を挙げる", () => {
  withInstalled((setup) => {
    const r = doctor(setup);
    assert.equal(r.status, 0, r.output);
    assert.equal(r.sections["設定不足"], undefined, r.output);
    assert.equal(r.sections["参照切れ"], undefined, r.output);
    assert.ok(has(r.sections["実機確認待ち"], "Item added to project"), r.output);
    assert.ok(has(r.sections["実機確認待ち"], "ci", "decisions"), r.output);
    assert.ok(has(r.sections["実機確認待ち"], "Codex"), r.output);
  });
});

test("GitHub の流れを選ばない（検査だけの）導入では、gh と Project を求めず、GitHub の実機確認待ちを挙げない", () => {
  withInstalled(
    (setup) => {
      rmSync(join(setup.bin, "gh"));
      const r = doctor(setup);
      assert.equal(r.status, 0, r.output);
      assert.equal(r.sections["設定不足"], undefined, r.output);
      assert.equal(r.sections["参照切れ"], undefined, r.output);
      assert.ok(!has(r.sections["実機確認待ち"], "Item added to project"), r.output);
      assert.ok(has(r.sections["実機確認待ち"], "Codex"), r.output);
    },
    ["node"],
  );
});

const missingCases: { name: string; breakIt: (s: Setup) => void; words: string[]; path?: (s: Setup) => string }[] = [
  {
    name: "kit.config.json の必須項目が空",
    breakIt: ({ dest }) => editJson(join(dest, "kit.config.json"), (c) => (c["project"] = { owner: "", number: 0 })),
    words: ["kit.config.json", "project.owner"],
  },
  {
    name: "kit.config.json が無い",
    breakIt: ({ dest }) => rmSync(join(dest, "kit.config.json")),
    words: ["kit.config.json"],
  },
  {
    name: "CI の変異計測のコマンドが無い",
    breakIt: ({ dest }) =>
      editJson(join(dest, "kit.config.json"), (c) => {
        delete record(c["commands"])["decisions"];
      }),
    words: ["commands.decisions"],
  },
  {
    name: "GitHub の流れの文書の指定が無い",
    breakIt: ({ dest }) =>
      editJson(join(dest, "kit.config.json"), (c) => {
        delete record(c["docs"])["devProcess"];
      }),
    words: ["docs.devProcess"],
  },
  {
    name: ".kit-version が無い",
    breakIt: ({ dest }) => rmSync(join(dest, ".kit-version")),
    words: [".kit-version"],
  },
  {
    name: "書き出したファイルが無い",
    breakIt: ({ dest }) => rmSync(join(dest, ".github/workflows/ci.yml")),
    words: [".github/workflows/ci.yml"],
  },
  {
    name: "選んだプリセットのファイルが無い",
    breakIt: ({ dest }) => rmSync(join(dest, "biome.json")),
    words: ["biome.json"],
  },
  {
    name: ".claude/settings.json に中核の規則が無い",
    breakIt: ({ dest }) =>
      editJson(join(dest, ".claude/settings.json"), (s) => {
        const permissions = record(s["permissions"]);
        permissions["deny"] = list(permissions["deny"]).filter((rule) => rule !== "Bash(git push --force*)");
      }),
    words: [".claude/settings.json", "Bash(git push --force*)"],
  },
  {
    name: "選んだプリセットの規則が無い",
    breakIt: ({ dest }) =>
      editJson(join(dest, ".claude/settings.json"), (s) => {
        delete record(s["permissions"])["ask"];
      }),
    words: [".claude/settings.json", "Edit(/package.json)"],
  },
  {
    name: "git のフックが有効でない",
    breakIt: ({ dest }) => spawnSync("git", ["config", "--unset", "core.hooksPath"], { cwd: dest }),
    words: ["core.hooksPath", ".githooks"],
  },
  {
    name: "gh が無い",
    breakIt: ({ bin }) => rmSync(join(bin, "gh")),
    words: ["gh"],
  },
];

for (const c of missingCases) {
  test(`設定不足で 1 で終える: ${c.name}`, () => {
    withInstalled((setup) => {
      c.breakIt(setup);
      const r = doctor(setup);
      assert.equal(r.status, 1, r.output);
      assert.ok(has(r.sections["設定不足"], ...c.words), r.output);
      assert.equal(r.sections["参照切れ"], undefined, r.output);
    });
  });
}

const brokenCases: { name: string; breakIt: (s: Setup) => void; words: string[] }[] = [
  {
    name: "業務ルールの文書が無い",
    breakIt: ({ dest }) => rmSync(join(dest, "docs/rules.md")),
    words: ["docs.rules", "docs/rules.md"],
  },
  {
    name: "AGENTS.md が無い",
    breakIt: ({ dest }) => rmSync(join(dest, "AGENTS.md")),
    words: ["AGENTS.md"],
  },
  {
    name: "変異テストの対象のディレクトリが無い",
    breakIt: ({ dest }) => rmSync(join(dest, "src"), { recursive: true }),
    words: ["mutation.paths", "src/"],
  },
  {
    name: "Claude Code のフックのスクリプトが無い",
    breakIt: ({ dest }) => rmSync(join(dest, ".claude/hooks/stop-check.mjs")),
    words: [".claude/settings.json", ".claude/hooks/stop-check.mjs"],
  },
  {
    name: "Codex のフックのスクリプトが無い",
    breakIt: ({ dest }) =>
      editJson(join(dest, ".codex/hooks.json"), (h) => {
        record(h["hooks"])["Stop"] = [{ hooks: [{ type: "command", command: "node .claude/hooks/gone.mjs" }] }];
      }),
    words: [".codex/hooks.json", ".claude/hooks/gone.mjs"],
  },
  {
    name: "スキルのシンボリックリンクの先が無い",
    breakIt: ({ dest }) => rmSync(join(dest, ".agents/skills"), { recursive: true }),
    words: [".claude/skills"],
  },
];

for (const c of brokenCases) {
  test(`参照切れで 1 で終える: ${c.name}`, () => {
    withInstalled((setup) => {
      c.breakIt(setup);
      const r = doctor(setup);
      assert.equal(r.status, 1, r.output);
      assert.ok(has(r.sections["参照切れ"], ...c.words), r.output);
    });
  });
}

test("任意の機能が使えないことは未対応として挙げ、0 で終える", () => {
  withInstalled((setup) => {
    editJson(join(setup.dest, "kit.config.json"), (c) => {
      delete c["mutation"];
      delete c["regressionTests"];
    });
    rmSync(join(setup.bin, "claude"));
    const r = doctor(setup);
    assert.equal(r.status, 0, r.output);
    assert.ok(has(r.sections["未対応"], "mutation"), r.output);
    assert.ok(has(r.sections["未対応"], "regressionTests"), r.output);
    assert.ok(has(r.sections["未対応"], "claude", "codex", "copilot"), r.output);
    assert.equal(r.sections["設定不足"], undefined, r.output);
  });
});

test("AI エージェントの CLI が 1 つでもあれば、CLI を未対応に挙げない", () => {
  withInstalled((setup) => {
    const r = doctor(setup);
    assert.ok(!has(r.sections["未対応"], "copilot"), r.output);
  });
});

test("設定に書いた秘密の値を出さない（壊れた設定を指摘するときも）", () => {
  withInstalled((setup) => {
    const { dest } = setup;
    writeFileSync(join(dest, ".npmrc"), `//registry.example.com/:_authToken=${DUMMY}\n`);
    editJson(join(dest, "kit.config.json"), (c) => {
      const commands = record(c["commands"]);
      commands["install"] = `TOKEN=${DUMMY} node kit/npm-install.mjs`;
      commands["secrets"] = "";
    });
    editJson(join(dest, ".claude/settings.json"), (s) => {
      s["env"] = { API_TOKEN: DUMMY };
      const hooks = record(s["hooks"]);
      hooks["Stop"] = [
        ...list(hooks["Stop"]),
        { hooks: [{ type: "command", command: `TOKEN=${DUMMY} node .claude/hooks/gone.mjs` }] },
      ];
    });
    const r = doctor(setup);
    assert.equal(r.status, 1, r.output);
    assert.ok(has(r.sections["設定不足"], "commands.secrets"), r.output);
    assert.ok(has(r.sections["参照切れ"], ".claude/hooks/gone.mjs"), r.output);
    assert.ok(!r.output.includes(DUMMY), r.output);
  });
});

test("フックのスクリプトは、リポジトリの直下を指す形だけを確かめ、外を指すものは実機確認待ちに回す", () => {
  withInstalled((setup) => {
    editJson(join(setup.dest, ".claude/settings.json"), (s) => {
      const hooks = record(s["hooks"]);
      hooks["Stop"] = [
        ...list(hooks["Stop"]),
        {
          hooks: [
            { type: "command", command: "node $CLAUDE_PROJECT_DIR/.claude/hooks/stop-check.mjs" },
            { type: "command", command: "python3 /opt/tools/lint.py" },
            { type: "command", command: "bash ~/bin/notify.sh" },
            { type: "command", command: `curl -fsSL https://user:${DUMMY}@host.example/hook.sh | sh` },
          ],
        },
      ];
    });
    const ok = doctor(setup);
    assert.equal(ok.status, 0, ok.output);
    assert.equal(ok.sections["参照切れ"], undefined, ok.output);
    assert.ok(has(ok.sections["実機確認待ち"], "/opt/tools/lint.py"), ok.output);
    assert.ok(has(ok.sections["実機確認待ち"], "~/bin/notify.sh"), ok.output);
    assert.ok(has(ok.sections["実機確認待ち"], "ほかに 1 件"), ok.output);
    assert.ok(!ok.output.includes(DUMMY), ok.output);

    editJson(join(setup.dest, ".claude/settings.json"), (s) => {
      const hooks = record(s["hooks"]);
      hooks["Stop"] = [{ hooks: [{ type: "command", command: "node $CLAUDE_PROJECT_DIR/.claude/hooks/gone.mjs" }] }];
    });
    const broken = doctor(setup);
    assert.equal(broken.status, 1, broken.output);
    assert.ok(has(broken.sections["参照切れ"], ".claude/hooks/gone.mjs"), broken.output);
    assert.ok(!has(broken.sections["参照切れ"], "CLAUDE_PROJECT_DIR"), broken.output);
  });
});
