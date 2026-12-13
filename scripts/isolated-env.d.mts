// scripts/isolated-env.mjs の型（単体テスト test/isolated-env.test.ts から読むため）
export function freePort(preferred: number): Promise<number>;
export function writeIsolatedEnv(dir: string, baseUrl: string, options?: { keep?: boolean }): string;
