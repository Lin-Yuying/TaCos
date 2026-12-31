"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { AgentEngineId, CodexModel } from "@/lib/ai-constants";
import type { HarnessCommand } from "@/lib/harness/types";
import { commandsForHarness } from "@/lib/harness/commands";
import { readJson } from "@/lib/ui/request";

type State = {
  models: CodexModel[] | null;
  commands: HarnessCommand[] | null;
  loading: boolean;
  stale: boolean;
};
const empty: State = { models: null, commands: null, loading: false, stale: false };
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

/** Merge slash commands discovered live during a turn (Claude/CodeBuddy init, ACP updates) into the UI cache. */
export function mergeDiscoveredHarnessCommands(
  workspace: string,
  scope: string,
  engine: AgentEngineId,
  incoming: HarnessCommand[]
) {
  if (!incoming.length) return;
  const key = `${scope}:${workspace}:${engine}`;
  const previous = cache.get(key) ?? empty;
  const merged = commandsForHarness(engine, [...(previous.commands ?? []), ...incoming]);
  publish(key, { ...previous, commands: merged });
}

function readChoices(key: string, url: string, engine: AgentEngineId) {
  if (pending.has(key)) return;
  const previous = cache.get(key) ?? empty;
  publish(key, { ...previous, loading: true, stale: false });
  const work = readJson(
    url,
    (data): data is { models: CodexModel[]; commands?: HarnessCommand[]; stale: boolean } =>
      !!data && typeof data === "object" && "models" in data && Array.isArray(data.models),
    AbortSignal.timeout(17_000)
  )
    .then((data) => {
      const incomingCommands = Array.isArray(data.commands) ? data.commands : null;
      const mergedCommands = incomingCommands
        ? commandsForHarness(engine, [...(previous.commands ?? []), ...incomingCommands])
        : previous.commands;
      publish(key, {
        models: data.models.length || !data.stale ? data.models : previous.models,
        commands: mergedCommands,
        loading: false,
        stale: data.stale,
      });
    })
    .catch(() => publish(key, { ...previous, loading: false, stale: true }))
    .finally(() => pending.delete(key));
  pending.set(key, work);
}

export function useAgentModelChoices(workspace: string, scope: string, engine: AgentEngineId, enabled: boolean) {
  const key = `${scope}:${workspace}:${engine}`;
  const getState = useCallback(() => cache.get(key) ?? empty, [key]);
  const state = useSyncExternalStore(subscribe, getState, () => empty);
  const refresh = useCallback(() => {
    if (enabled) readChoices(key, `/api/internal/${workspace}/agent/choices?engine=${engine}`, engine);
  }, [enabled, engine, key, workspace]);
  useEffect(() => {
    const cached = cache.get(key);
    if (!cached || cached.stale) refresh();
  }, [key, refresh]);
  return { ...state, refresh };
}
