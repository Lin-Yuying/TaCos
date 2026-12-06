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
 * Plan usage of a harness's own subscription. `compact` (Settings › Harness, design-final p15/04)
 * is one inline piece of the version line: " · Plan usage: ▬ 64% left, resets Dec 8", or nothing
 * when the harness reports none.
 */
export function HarnessSubscription({ workspaceId, harnessId, compact = false }: { workspaceId: string; harnessId: string; compact?: boolean }) {
  const t = useT();
  const [info, setInfo] = useState<SubscriptionInfo | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    const result = await getHarnessSubscriptionAction(workspaceId, harnessId);
    setBusy(false);
    if (result.ok) setInfo(result.data);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, harnessId]);

  if (compact) {
    const window = info?.windows[0];
    if (!window) return <span hidden data-testid={`subscription-none-${harnessId}`} />;
    const left = Math.round(window.remainingPercent);
    return (
      <span className="inline-flex items-center gap-1.5" data-testid={`subscription-${harnessId}`} title={window.label}>
        <span aria-hidden>·</span>{t("Plan usage:")}
        <span className="relative inline-block h-1 w-[120px] rounded-sm bg-elevated" aria-hidden><i className="absolute inset-y-0 left-0 rounded-sm bg-[#8a8f98]" style={{ width: `${100 - left}%` }} /></span>
        <span className="tabular-nums">{t("{percent}% left", { percent: String(left) })}{window.resetsAt ? `, ${resetText(t, window.resetsAt)}` : ""}</span>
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
          {t("Plan usage:")}{t("Not reported")}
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
