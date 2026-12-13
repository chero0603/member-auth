// scripts/isolated-env.mjs の型（単体テスト test/isolated-env.test.ts から読むため）
export function reservePort(preferred: number): Promise<{ port: number; release: () => Promise<void> }>;
export function writeIsolatedEnv(dir: string, baseUrl: string, options?: { keep?: boolean }): string;
