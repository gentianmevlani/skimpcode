/** The usage of two runs as one; a price only when both have one. */
export function mergeUsage(acc, next) {
  if (!next) return acc;
  if (!acc) return { ...next };
  const bothPriced = acc.costUsd !== null && next.costUsd !== null;
  return {
    input: acc.input + next.input,
    cacheRead: acc.cacheRead + next.cacheRead,
    cacheWrite: acc.cacheWrite + next.cacheWrite,
    output: acc.output + next.output,
    costUsd: bothPriced ? acc.costUsd + next.costUsd : null,
    contextTokens: Math.max(acc.contextTokens ?? 0, next.contextTokens ?? 0) || null,
    contextWindow: next.contextWindow ?? acc.contextWindow ?? null,
    calls: acc.calls + next.calls,
  };
}
