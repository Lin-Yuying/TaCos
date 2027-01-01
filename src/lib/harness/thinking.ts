import type { TurnEvent } from "./types";

/** A thinking block as a step: the first line names it, the whole text streams and opens below. */
export function thinkingStep(
  id: string,
  text: string,
  status: "running" | "done" = "done"
): Extract<TurnEvent, { type: "step" }> | null {
  const body = text.trim();
  if (!body) return null;
  const firstLine = body.split("\n").find((line) => line.trim()) ?? body;
  const title = firstLine.replace(/^\s*#+\s*/, "").replace(/\*\*/g, "").trim().slice(0, 200);
  return { type: "step", id, kind: "thinking", title, detail: body, status };
}
