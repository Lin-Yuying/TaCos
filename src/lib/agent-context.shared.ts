// Shared with client components: no database imports.
/** When the API agent folds older turns into the stored summary (about 7k tokens). */
export const CONTEXT_COMPACT_CHARS = 28_000;

/** Approximate baseline tokens for AGENT_SYSTEM + WORK_RULES in src/lib/ai.ts. */
export const BASE_SYSTEM_PROMPT_TOKENS = 580;

/** CJK-aware rough token estimator (1.5 tok/CJK char, 0.28 tok/other char). */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const other = text.length - cjk;
  return Math.max(1, Math.round(cjk * 1.5 + other * 0.28));
}

/** Resolve the effective context window size for a given engine/model. */
export function inferContextWindow(engine: string, model: string, knownWindow?: number): number {
  if (knownWindow && knownWindow > 0) return knownWindow;
  const slug = model.toLowerCase();
  if (/1m\b|gemini-2\.5|gemini-3/.test(slug)) return 1_000_000;
  if (/gpt-6\.2-sol|gpt-6\.1-terra|gpt-6\.1-sol/.test(slug)) return 500_000;
  if (/gpt-6|gpt-5/.test(slug)) return 272_000;
  if (/claude/.test(slug) || engine === "claude") return 200_000;
  if (/gemini/.test(slug) || engine === "agy") return 200_000;
  return 128_000;
}

/**
 * Dynamic compaction threshold scaled to ~45% of the model's context window (clamped to
 * [28k, 180k] chars) so 200k–1M models keep more live turns while smaller models compact early.
 */
export function compactionThresholdChars(engine: string, model: string, knownWindow?: number): number {
  const windowTokens = inferContextWindow(engine, model, knownWindow);
  const chars = Math.round(windowTokens * 0.45 * 2.2);
  return Math.max(CONTEXT_COMPACT_CHARS, Math.min(180_000, chars));
}
