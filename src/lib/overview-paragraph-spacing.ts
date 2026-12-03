import { visiblePassage } from "./markdown";

export const OVERVIEW_LINE_HEIGHTS = [1, 1.15, 1.5, 2] as const;
export type ParagraphSpacing = { line: number; before: number; after: number };
export type OverviewSpacing = Record<string, ParagraphSpacing>;

export function overviewSpacingKeys(blocks: string[]) {
  const seen = new Map<string, number>();
  return blocks.map((raw) => {
    const text = visiblePassage(raw);
    if (!text) return "";
    // Two independent 32-bit fingerprints avoid storing another copy of private text.
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
      a = Math.imul(a ^ text.charCodeAt(i), 16777619);
      b = Math.imul(b, 33) ^ text.charCodeAt(i);
    }
    const basis = (a >>> 0).toString(36) + "_" + (b >>> 0).toString(36);
    const n = (seen.get(basis) ?? 0) + 1;
    seen.set(basis, n);
    return basis + "_" + n;
  });
}

export function paragraphSpacingVariables(value?: ParagraphSpacing) {
  return value ? {
    "--overview-custom-line": value.line,
    "--overview-custom-before": `${value.before}pt`,
    "--overview-custom-after": `${value.after}pt`,
  } : undefined;
}

export function isParagraphSpacing(value: unknown): value is ParagraphSpacing {
  if (!value || typeof value !== "object") return false;
  const { line, before, after } = value as Partial<ParagraphSpacing>;
  return OVERVIEW_LINE_HEIGHTS.some((n) => n === line) &&
    [before, after].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 48);
}
