import type { TurnEvent } from "@/lib/harness/types";

/**
 * Plan item 11 (decision 18): a background or proactive run is stopped only when it is stuck,
 * never for its total length while the harness keeps sending events. Three clocks:
 * - start: no event at all within `startMs` of opening the turn (the harness never answered);
 * - idle: no event for `idleMs` while no tool is running and nobody is asked to approve;
 * - tool: one step stays "running" for `toolMs`.
 */
export type WatchdogLimits = { startMs: number; idleMs: number; toolMs: number };

export const BACKGROUND_LIMITS: WatchdogLimits = {
  startMs: Number(process.env.TACOS_RUN_START_MS) || 2 * 60_000,
  idleMs: Number(process.env.TACOS_RUN_IDLE_MS) || 10 * 60_000,
  toolMs: Number(process.env.TACOS_RUN_TOOL_MS) || 30 * 60_000,
};

/** What the adapter's own total limit becomes under the watchdog: about 23 days (setTimeout's ceiling is 2^31 − 1 ms). */
export const NO_TOTAL_LIMIT_MS = 2_000_000_000;

function minutes(ms: number): string {
  const value = ms / 60_000;
  return value >= 1 ? `${Math.round(value)} min` : `${Math.round(ms / 1000)} s`;
}

export async function* guardTurn(
  events: AsyncIterable<TurnEvent>,
  abort: AbortController,
  limits: WatchdogLimits,
  now: () => number = Date.now,
): AsyncGenerator<TurnEvent> {
  const iterator = events[Symbol.asyncIterator]();
  const opened = now();
  let last: number | null = null;
  const running = new Map<string, number>();
  const asking = new Set<string>();
  let pending: Promise<IteratorResult<TurnEvent>> | null = null;

  const stuck = (): string | null => {
    const at = now();
    if (last === null) return at - opened >= limits.startMs ? `The harness did not start within ${minutes(limits.startMs)}.` : null;
    for (const started of running.values()) {
      if (at - started >= limits.toolMs) return `A tool ran for ${minutes(limits.toolMs)} without finishing.`;
    }
    if (running.size === 0 && asking.size === 0 && at - last >= limits.idleMs) return `Nothing happened for ${minutes(limits.idleMs)}.`;
    return null;
  };

  try {
    while (true) {
      pending ??= iterator.next();
      const tick = Math.max(50, Math.min(limits.startMs, limits.idleMs, limits.toolMs) / 4);
      let timer: ReturnType<typeof setTimeout> | null = null;
      const result = await Promise.race([
        pending,
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), tick); }),
      ]);
      if (timer) clearTimeout(timer);
      if (result === null) {
        const reason = stuck();
        if (reason) {
          abort.abort();
          yield { type: "error", message: `Stopped: ${reason}` };
          return;
        }
        continue;
      }
      pending = null;
      if (result.done) return;
      const event = result.value;
      last = now();
      if (event.type === "step") {
        if (event.status === "running") running.set(event.id, running.get(event.id) ?? last);
        else running.delete(event.id);
      }
      if (event.type === "approval") asking.add(event.requestId);
      if (event.type === "approval_done") asking.delete(event.requestId);
      yield event;
      if (event.type === "done" || event.type === "error") return;
    }
  } finally {
    void iterator.return?.();
  }
}
