// Node のプリセットの、ミューテーションテスト（kit/node/mutate.mjs）で、Stryker がテストを流すのに使う部品（test runner の
// プラグイン。名前は kit-node）。テストのファイルを 1 つのテストとし、1 つずつ別のプロセスで流す（判定は kit/node/mutate.ts）
// - 最初の実行（dryRun）: すべてのテストを、CPU の数の半分ずつ並べて流し、それぞれが通った変異を数える（kit/node/mutant-hits.mjs を、
//   テストのプロセスとその子プロセスに読み込ませる）。Stryker は、変異ごとに、それを通ったテストだけを選んで mutantRun に渡す
// - 変異ごと（mutantRun）: 変異を環境変数で有効にして（子プロセスにも引き継がれる）、選ばれたテストを流す
// - 時間の上限は Stryker が見張り、過ぎたら dispose を呼ぶ。流しているテストを、子プロセスごと止める
// - テストの中から動かされても、テストの終わり方（成否）を親のテストに渡さないように、NODE_TEST_CONTEXT は引き継がない
import { spawn } from "node:child_process";
import { globSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { addHits, dryRunResult, runMutant, workers } from "./mutate.ts";

const TESTS = "test/**/*.test.ts";
const HITS = new URL("./mutant-hits.mjs", import.meta.url).href;
/** 出力は、落ちた理由が分かる末尾だけを残す */
const OUTPUT_LIMIT = 4000;

class KitNodeRunner {
  static inject = [];
  /** 流しているテストのプロセス */
  #running = new Set();
  #disposed = false;

  capabilities() {
    // 変異ごとに、テストのプロセスを新しく始めるので、読み込みのときに通る変異も有効にできる
    return { reloadEnvironment: true };
  }

  /** test を、env を足した環境変数で流す */
  #run(test, env) {
    if (this.#disposed) return Promise.resolve({ ok: false, output: "止めた", ms: 0 });
    return new Promise((resolve) => {
      const start = performance.now();
      const child = spawn(process.execPath, ["--test", test], {
        env: { ...process.env, NODE_TEST_CONTEXT: undefined, __STRYKER_ACTIVE_MUTANT__: undefined, ...env },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.#running.add(child);
      let output = "";
      const keep = (chunk) => {
        output = (output + chunk).slice(-OUTPUT_LIMIT);
      };
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      const done = (ok) => {
        this.#running.delete(child);
        resolve({ ok, output, ms: performance.now() - start });
      };
      child.on("error", (error) => {
        keep(String(error));
        done(false);
      });
      child.on("close", (code) => done(code === 0));
    });
  }

  async dryRun() {
    const dir = mkdtempSync(join(tmpdir(), "kit-mutant-hits-"));
    try {
      const queue = globSync(TESTS).toSorted();
      const runs = [];
      const worker = async () => {
        for (let test = queue.shift(); test !== undefined; test = queue.shift()) {
          const out = mkdtempSync(join(dir, "test-"));
          const env = {
            NODE_OPTIONS: `${process.env["NODE_OPTIONS"] ?? ""} --import=${HITS}`.trim(),
            KIT_MUTANT_HITS: out,
          };
          // 落ちたテストはもう 1 度流す（負荷でまれに落ちるテストで、計測を止めないため）。通った変異は、両方を足す
          let result = await this.#run(test, env);
          if (!result.ok) result = await this.#run(test, env);
          const hits = addHits(readdirSync(out).map((name) => JSON.parse(readFileSync(join(out, name), "utf8"))));
          runs.push({ test, ...result, hits });
        }
      };
      await Promise.all(Array.from({ length: workers(availableParallelism()) }, worker));
      return dryRunResult(runs);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async mutantRun({ activeMutant, testFilter }) {
    // テストの選び方が無いとき（Stryker が、どのテストが通るかを知らないとき）は、すべてを流す
    const tests = testFilter ?? globSync(TESTS).toSorted();
    return runMutant(tests, (test) => this.#run(test, { __STRYKER_ACTIVE_MUTANT__: activeMutant.id }));
  }

  async dispose() {
    this.#disposed = true;
    for (const child of this.#running) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // すでに終わっている
      }
    }
  }
}

export const strykerPlugins = [{ kind: "TestRunner", name: "kit-node", injectableClass: KitNodeRunner }];
