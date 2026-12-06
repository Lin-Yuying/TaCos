"use client";

import { useCallback, useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { useT } from "@/components/i18n-context";

/**
 * design-final p20/06: a line at the top of the page while the connection is gone, with
 * Retry now. It follows the browser's online/offline events; Retry now asks the server
 * directly, so a server that is back hides the line even if the event never came.
 */
export function ConnectionBanner() {
  const t = useT();
  const [offline, setOffline] = useState(false);
  const [checking, setChecking] = useState(false);

  const probe = useCallback(async () => {
    setChecking(true);
    try {
      // Any answer from the server, even a degraded one, means it is reachable again.
      await fetch("/api/health", { cache: "no-store" });
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const down = () => setOffline(true);
    const up = () => void probe();
    window.addEventListener("offline", down);
    window.addEventListener("online", up);
    if (!navigator.onLine) down();
    return () => {
      window.removeEventListener("offline", down);
      window.removeEventListener("online", up);
    };
  }, [probe]);

  // While offline, look again every 10 seconds.
  useEffect(() => {
    if (!offline) return;
    const timer = setInterval(() => void probe(), 10_000);
    return () => clearInterval(timer);
  }, [offline, probe]);

  if (!offline) return null;
  return (
    <div role="status" data-testid="connection-banner" className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-surface px-5 text-small text-muted">
      <WifiOff size={14} className="shrink-0 text-[#f2994a]" aria-hidden />
      <span className="min-w-0 truncate">{t("Reconnecting… changes won’t save until the connection is back")}</span>
      <button type="button" disabled={checking} onClick={() => void probe()} className="ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-small text-muted transition-colors hover:bg-active hover:text-text disabled:opacity-50">
        {t("Retry now")}
      </button>
    </div>
  );
}
