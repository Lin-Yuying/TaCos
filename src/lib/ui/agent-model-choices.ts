"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { AgentEngineId, CodexModel } from "@/lib/ai-constants";
import { readJson } from "@/lib/ui/request";

type State = { models: CodexModel[] | null; loading: boolean; stale: boolean };
const empty: State = { models: null, loading: false, stale: false };
const cache = new Map<string, State>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
function publish(key: string, state: State) {
  cache.set(key, state);
  listeners.forEach((listener) => listener());
}

function readChoices(key: string, url: string) {
  if (pending.has(key)) return;
  const previous = cache.get(key) ?? empty;
  publish(key, { ...previous, loading: true, stale: false });
  const work = readJson(url, (data): data is { models: CodexModel[]; stale: boolean } =>
    !!data && typeof data === "object" && "models" in data && Array.isArray(data.models),
    AbortSignal.timeout(17_000),
  ).then((data) => publish(key, {
    models: data.models.length || !data.stale ? data.models : previous.models,
    loading: false,
    stale: data.stale,
  })).catch(() => publish(key, { ...previous, loading: false, stale: true }))
    .finally(() => pending.delete(key));
  pending.set(key, work);
}

export function useAgentModelChoices(workspace: string, scope: string, engine: AgentEngineId, enabled: boolean) {
  const key = `${scope}:${workspace}:${engine}`;
  const getState = useCallback(() => cache.get(key) ?? empty, [key]);
  const state = useSyncExternalStore(subscribe, getState, () => empty);
  const refresh = useCallback(() => {
    if (enabled) readChoices(key, `/api/internal/${workspace}/agent/choices?engine=${engine}`);
  }, [enabled, engine, key, workspace]);
  useEffect(() => {
    const cached = cache.get(key);
    if (!cached || cached.stale) refresh();
  }, [key, refresh]);
  return { ...state, refresh };
}
