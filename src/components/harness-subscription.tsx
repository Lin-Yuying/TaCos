"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { getHarnessSubscriptionAction } from "@/app/agent-actions";
import type { SubscriptionInfo } from "@/lib/harness/types";
import { useT } from "@/components/i18n-context";

function resetText(t: ReturnType<typeof useT>, iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  const minutes = Math.max(0, Math.round((date.getTime() - Date.now()) / 60_000));
  if (minutes < 60) return t("resets in {minutes}m", { minutes: String(minutes) });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t("resets in {hours}h", { hours: String(hours) });
  return t("resets {date}", { date: date.toLocaleDateString() });
}

// #79: plan usage only where the harness reports it. Codex does; the rest say so.
/**
 * Plan usage of a harness's own subscription. `compact` (Settings › Harness) shows every reported
 * window inline with a mini refresh icon, and skips querying when `enabled` is false.
 */
export function HarnessSubscription({
  workspaceId,
  harnessId,
  compact = false,
  enabled = true,
}: {
  workspaceId: string;
  harnessId: string;
  compact?: boolean;
  enabled?: boolean;
}) {
  const t = useT();
  const [info, setInfo] = useState<SubscriptionInfo | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    if (!enabled) return;
    setBusy(true);
    const result = await getHarnessSubscriptionAction(workspaceId, harnessId);
    setBusy(false);
    if (result.ok) setInfo(result.data);
  }

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, harnessId, enabled]);

  if (!enabled) return null;

  if (compact) {
    const windows = info?.windows ?? [];
    if (windows.length === 0) return <span hidden data-testid={`subscription-none-${harnessId}`} />;
    const primary = windows[0];
    const primaryLeft = Math.round(primary.remainingPercent);
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-meta tabular-nums" data-testid={`subscription-${harnessId}`}>
        <span aria-hidden>·</span>
        <span>{t("Plan usage:")}</span>
        <span className="inline-flex items-center gap-1.5" title={primary.label}>
          <span className="relative inline-block h-[5px] w-[52px] overflow-hidden rounded-full bg-elevated" aria-hidden>
            <i className="absolute inset-y-0 left-0 rounded-full bg-text/80" style={{ width: `${Math.max(0, Math.min(100, 100 - primaryLeft))}%` }} />
          </span>
          <span>
            {t("{percent}% left", { percent: String(primaryLeft) })}
            {primary.resetsAt ? `, ${resetText(t, primary.resetsAt)}` : ""}
          </span>
        </span>
        {windows.slice(1).map((win) => (
          <span key={win.id} className="inline-flex items-center gap-1" title={win.resetsAt ? resetText(t, win.resetsAt) : win.label}>
            <span aria-hidden>·</span>
            <span>{win.label}</span>
            <span>{t("{percent}% left", { percent: String(Math.round(win.remainingPercent)) })}</span>
          </span>
        ))}
        <button
          type="button"
          onClick={() => void load()}
          disabled={busy}
          aria-label={t("Refresh plan usage")}
          title={t("Refresh plan usage")}
          className="rounded-md p-0.5 text-faint hover:bg-elevated hover:text-text disabled:opacity-40"
        >
          <RefreshCw size={11} className={busy ? "animate-spin" : ""} aria-hidden />
        </button>
      </span>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small" data-testid={`subscription-${harnessId}`}>
      {!info ? (
        <span className="text-faint">{t("Checking plan usage…")}</span>
      ) : info.windows.length > 0 ? (
        info.windows.map((window) => (
          <span key={window.id} className="flex items-center gap-1.5">
            <span>{window.label}</span>
            <span className="font-variant-numeric tabular-nums text-text">
              {t("{percent}% left", { percent: String(Math.round(window.remainingPercent)) })}
            </span>
            {window.resetsAt && <span className="text-caption text-faint">{resetText(t, window.resetsAt)}</span>}
          </span>
        ))
      ) : (
        <span className="text-faint" data-testid={`subscription-none-${harnessId}`}>
          {t("Plan usage:")} {t("Not reported")}
          {info.hint ? <span className="text-caption"> · {t(info.hint)}</span> : null}
        </span>
      )}
      <button
        type="button"
        onClick={() => void load()}
        disabled={busy}
        aria-label={t("Refresh plan usage")}
        className="rounded-md p-0.5 text-faint hover:bg-elevated hover:text-text disabled:opacity-40"
      >
        <RefreshCw size={11} className={busy ? "animate-spin" : ""} />
      </button>
    </div>
  );
}
