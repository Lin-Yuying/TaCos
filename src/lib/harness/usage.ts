import type { TurnUsage } from "./types";

/**
 * A turn's running usage total. Every consumer keeps the last usage event of a turn, so an
 * adapter that sees one count per model call adds them here and pushes the total each time.
 * TaCos counts all input, cached or not, in inputTokens; cachedTokens is the part read from
 * the provider's prompt cache.
 */
export function usageTotal() {
  const total: TurnUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, contextTokens: 0, lastCachedTokens: 0 };
  return {
    add(part: { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; reasoning?: unknown }): TurnUsage {
      const read = count(part.cacheRead);
      const callInput = count(part.input) + read + count(part.cacheWrite);
      total.inputTokens += callInput;
      total.outputTokens += count(part.output);
      total.cachedTokens += read;
      total.reasoningTokens += count(part.reasoning);
      if (callInput > 0) {
        total.contextTokens = callInput;
        total.lastCachedTokens = read;
      }
      return { ...total };
    },
  };
}

export function count(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}
