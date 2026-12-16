import { globSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { collect, evaluate } from "../test/decision.ts";

export const suites = {
  ...Object.fromEntries(
    globSync(["src/domain/**/*.ts", "src/usecases/**/*.ts"]).map((file) => [
      file.split(sep).join("/"),
      [basename(file, ".ts")],
    ]),
  ),
  "src/domain/fields.ts": ["fields", "phone", "field-rules"],
  "src/domain/member.ts": ["member", "mail"],
  "kit/gate.ts": ["verify-gate", "merge-gate"],
};

class DecisionRunner {
  static inject = [];
  #iteration = 0;

  capabilities() {
    return { reloadEnvironment: true };
  }

  async #run(file, id) {
    // 変異を有効にしてから対象とテストを再評価する。対象は判定だけを持つモジュールに限る。
    const target = pathToFileURL(file).href;
    const query = "?run=" + ++this.#iteration;
    globalThis.__stryker__ = { activeMutant: id };
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        const result = next(specifier, context);
        // 間接的に判定を読むモジュールも毎回読み直し、依存先のキャッシュに古い変異を残さない。
        return result.url === target || result.url.startsWith(new URL("../src/", import.meta.url).href)
          ? { ...result, url: result.url + query }
          : result;
      },
    });
    const failures = [];
    const timezone = process.env.TZ;
    try {
      for (const suite of suites[file]) {
        const cases = await collect(() => import(`../test/${suite}.test.ts${query}`));
        if (process.env.DECISION_REVERSE === "1") cases.reverse();
        for (const item of cases) {
          const failure = await evaluate([item], target + query);
          if (failure) failures.push(suite + ": " + failure);
        }
      }
      return failures;
    } catch (error) {
      // 初期化時に対象の式自体が例外を投げる場合も、同じ変異による再現を要求する。
      if (error instanceof Error && error.stack?.includes(target + query)) return ["初期化: " + error.message];
      throw error;
    } finally {
      hooks.deregister();
      if (timezone === undefined) delete process.env.TZ;
      else process.env.TZ = timezone;
    }
  }

  async dryRun() {
    const tests = [];
    for (const file of Object.keys(suites)) {
      const start = performance.now();
      const [failure] = await this.#run(file, undefined);
      if (failure) throw new Error(failure);
      tests.push({ id: file, name: file, status: 0, timeSpentMs: performance.now() - start });
    }
    return { status: "complete", tests };
  }

  async mutantRun({ activeMutant }) {
    const file = relative(process.cwd(), activeMutant.fileName).split(sep).join("/");
    try {
      const failures = await this.#run(file, activeMutant.id);
      if (!failures.length) return { status: "survived", nrOfTests: 1 };
      // 乱数を扱うテストでは、最初に気付くテストが変わることがある。同じテストで再現したものだけを採用する。
      const again = await this.#run(file, activeMutant.id);
      const failure = failures.find((message) => again.includes(message));
      return failure
        ? { status: "killed", killedBy: [file], failureMessage: failure, nrOfTests: 1 }
        : { status: "error", errorMessage: "再現しない失敗: " + failures.join(", ") };
    } catch (error) {
      return { status: "error", errorMessage: String(error) };
    }
  }
}

export const strykerPlugins = [{ kind: "TestRunner", name: "kit-node", injectableClass: DecisionRunner }];
