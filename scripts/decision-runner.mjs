import { registerHooks } from "node:module";
import { relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { collect, evaluate } from "../test/decision.ts";

export const suites = {
  "src/domain/throttle.ts": ["throttle"],
  "src/domain/signup.ts": ["signup"],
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
        return result.url === target ? { ...result, url: target + query } : result;
      },
    });
    try {
      for (const suite of suites[file]) {
        const cases = await collect(() => import(`../test/${suite}.test.ts${query}`));
        const failure = await evaluate(cases, target + query);
        if (failure) return failure;
      }
      return undefined;
    } finally {
      hooks.deregister();
    }
  }

  async dryRun() {
    const tests = [];
    for (const file of Object.keys(suites)) {
      const start = performance.now();
      const failure = await this.#run(file, undefined);
      if (failure) throw new Error(failure);
      tests.push({ id: file, name: file, status: 0, timeSpentMs: performance.now() - start });
    }
    return { status: "complete", tests };
  }

  async mutantRun({ activeMutant }) {
    const file = relative(process.cwd(), activeMutant.fileName).split(sep).join("/");
    try {
      const failure = await this.#run(file, activeMutant.id);
      if (failure && (await this.#run(file, activeMutant.id)) !== failure) {
        return { status: "error", errorMessage: "再現しない失敗: " + failure };
      }
      return failure
        ? { status: "killed", killedBy: [file], failureMessage: failure, nrOfTests: 1 }
        : { status: "survived", nrOfTests: 1 };
    } catch (error) {
      return { status: "error", errorMessage: String(error) };
    }
  }
}

export const strykerPlugins = [{ kind: "TestRunner", name: "kit-node", injectableClass: DecisionRunner }];
