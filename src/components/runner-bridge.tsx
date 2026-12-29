"use client";

import { useEffect } from "react";
import type { ModelDiscoveryView, ModelKeysView, ModelTestView } from "@/lib/ai-constants";
import type { ImportCandidate } from "@/lib/model-import";

export type DesktopRunner = {
  status: () => Promise<{ running: boolean; userId: string | null }>;
  ensure: (input: { token: string; userId: string }) => Promise<void>;
  stop: () => Promise<void>;
  keys: {
    list: () => Promise<DesktopResult<ModelKeysView>>;
    save: (input: { id?: string; label: string; baseUrl: string; key: string; models: string; anthropicUrl?: string }) => Promise<
      DesktopResult<{ view: ModelKeysView; verified: boolean }>
    >;
    remove: (id: string) => Promise<DesktopResult<ModelKeysView>>;
    setEditModel: (id: string, model: string) => Promise<DesktopResult<ModelKeysView>>;
    // Added in 3.1.3: an older desktop app has none of these.
    test?: (id: string) => Promise<DesktopResult<ModelKeysView>>;
    models?: (id: string) => Promise<DesktopResult<string[]>>;
    discoverModels?: (input: { id?: string; baseUrl: string; key: string; anthropicUrl?: string }) => Promise<DesktopResult<ModelDiscoveryView>>;
    testModel?: (input: { id?: string; baseUrl: string; key: string; anthropicUrl?: string; model: string }) => Promise<DesktopResult<ModelTestView>>;
    findImports?: () => Promise<DesktopResult<ImportCandidate[]>>;
    importKeys?: (refs: string[]) => Promise<DesktopResult<{ view: ModelKeysView; failed: { ref: string; error: string }[] }>>;
  };
};

export type DesktopResult<T> = { ok: true; data: T } | { ok: false; error: string };

export function desktopRunner(): DesktopRunner | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { tacosDesktop?: { runner?: DesktopRunner } }).tacosDesktop?.runner;
}

export async function stopUserRunner(userId: string) {
  const runner = desktopRunner();
  if (!runner) return;
  const status = await runner.status().catch(() => null);
  if (status?.running && status.userId === userId) await runner.stop().catch(() => {});
}

const CHECK_MS = 5 * 60_000;

// Connected to a server, the desktop app is what runs this person's Agent. A browser has nothing
// to start, so it stays quiet here and Agent shows the computer as away.
export function RunnerBridge({ userId }: { userId: string }) {
  useEffect(() => {
    const runner = desktopRunner();
    if (!runner) return;
    let cancelled = false;
    const check = async () => {
      const status = await runner.status();
      if (cancelled) return;
      if (status.running && status.userId === userId) return;
      if (status.running && status.userId && status.userId !== userId) {
        await runner.stop().catch(() => {});
        if (cancelled) return;
      }
      const response = await fetch("/api/runner/token", { method: "POST" });
      if (!response.ok || cancelled) return;
      const { token } = (await response.json()) as { token?: string };
      if (token && !cancelled) await runner.ensure({ token, userId });
    };
    void check().catch(() => {});
    const timer = setInterval(() => void check().catch(() => {}), CHECK_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [userId]);
  return null;
}
