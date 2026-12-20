// .claude/hooks/agent-policy.mjs の型（単体テスト test/agent-policy.test.ts から読むため）
export function shellDecision(plain: string): "deny" | "ask" | "allow";
