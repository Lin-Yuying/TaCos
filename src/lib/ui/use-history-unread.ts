"use client";

import { useCallback } from "react";
import { useStoredJson } from "@/lib/use-stored-json";

export type HistoryUpdate = { actorId?: string | null; at: string };

export function historyWatermarks(updates: readonly HistoryUpdate[], viewerId: string): number[] {
  return updates.flatMap(({ actorId, at }) => {
    if (!actorId || actorId === viewerId) return [];
    const stamp = Date.parse(at);
    return Number.isFinite(stamp) ? [stamp] : [];
  });
}

// Task and document read positions are personal and scoped to the current device.
export function useHistoryUnread(scope: string, kind: "task" | "document", id: string, viewerId: string, updates: readonly HistoryUpdate[]) {
  const [seenAt, setSeenAt] = useStoredJson(`tacos.history.seen.${scope}.${kind}.${id}`, 0);
  const count = historyWatermarks(updates, viewerId).filter((at) => at > seenAt).length;
  const markRead = useCallback((viewed: readonly HistoryUpdate[]) => {
    const latest = Math.max(0, ...historyWatermarks(viewed, viewerId));
    if (latest) setSeenAt((seen) => Math.max(latest, seen));
  }, [setSeenAt, viewerId]);
  return { count, markRead };
}
