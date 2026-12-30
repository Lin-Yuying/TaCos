"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { getHarnessSubscriptionAction } from "@/app/agent-actions";
import { HarnessGlyph } from "@/components/agent-harness-glyph";
import { useLocale, useT } from "@/components/i18n-context";
import type { AgentHarnessOption } from "@/lib/ai-constants";
import type { SubscriptionInfo } from "@/lib/harness/types";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";

function resetDay(at: string, locale: string) {
  const when = new Date(at);
  const soon = when.getTime() - Date.now() < 7 * 24 * 3600 * 1000;
  return when.toLocaleDateString(locale, soon ? { weekday: "long" } : { month: "short", day: "numeric" });
}

const SHORT_NAME: Record<string, string> = {
  codex: "Codex",
  claude: "Claude",
  agy: "Agy",
  opencode: "OC",
  pi: "Pi",
  dsh: "DSH",
  codebuddy: "CB",
  acp: "ACP",
  api: "API",
};

/**
 * Orca-inspired docked bottom quota strip for ThreadSidebar.
 * Reads real subscription status via getHarnessSubscriptionAction for available harnesses
 * without crowding the composer footer. Never invents percentages when unreported.
 */
export function AgentQuotaStrip({
  workspaceId,
  engines,
  activeEngine,
}: {
  workspaceId: string;
  engines: AgentHarnessOption[];
  activeEngine?: string;
}) {
  const t = useT();
  const locale = useLocale() === "zh" ? "zh-CN" : "en-US";
  const [byEngine, setByEngine] = useState<Record<string, SubscriptionInfo | null>>({});
  const [loading, setLoading] = useState(false);

  const tracked = useMemo(() => {
    const avail = engines.filter((e) => e.available);
    // Prioritize active engine + up to 3 available engines so the strip stays crisp on one row.
    const ordered = [...avail].sort((a, b) => {
      if (a.id === activeEngine) return -1;
      if (b.id === activeEngine) return 1;
      if (a.source !== "api" && b.source === "api") return -1;
      if (a.source === "api" && b.source !== "api") return 1;
      return 0;
    });
    return ordered.slice(0, 3);
  }, [engines, activeEngine]);

  const probeIds = useMemo(
    () => tracked.filter((e) => e.id !== "api" && e.source !== "api").map((e) => e.id),
    [tracked]
  );

  const refresh = useCallback(async () => {
    if (probeIds.length === 0) return;
    setLoading(true);
    try {
      const results = await Promise.all(
        probeIds.map(async (id) => {
          try {
            const res = await getHarnessSubscriptionAction(workspaceId, id);
            return [id, res.ok ? res.data : null] as const;
          } catch {
            return [id, null] as const;
          }
        })
      );
      setByEngine((prev) => {
        const next = { ...prev };
        for (const [id, info] of results) next[id] = info;
        return next;
      });
    } finally {
      setLoading(false);
    }
  }, [workspaceId, probeIds]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (tracked.length === 0) return null;

  return (
    <div
      data-testid="agent-quota-strip"
      className="flex h-9 shrink-0 items-center gap-1.5 border-t border-border bg-surface px-2.5 text-caption tabular-nums text-faint"
    >
      <span className="shrink-0 text-faint">{t("Quota")}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {tracked.map((entry) => {
          const isApi = entry.id === "api" || entry.source === "api";
          const info = byEngine[entry.id];
          const first = info?.windows?.[0];
          const label = t(entry.label || HARNESS_LABEL[entry.id] || entry.id);
          let valueText = "—";
          let title = label;
          if (isApi) {
            valueText = t("API");
            title = `${label} · ${t("API")}`;
          } else if (first) {
            valueText = `${Math.round(first.remainingPercent)}%`;
            title = `${label} · ${
              first.resetsAt
                ? t("Plan {percent}% left, resets {when}", {
                    percent: String(Math.round(first.remainingPercent)),
                    when: resetDay(first.resetsAt, locale),
                  })
                : t("Plan {percent}% left", { percent: String(Math.round(first.remainingPercent)) })
            }`;
          } else if (info !== undefined) {
            valueText = SHORT_NAME[entry.id] ?? label;
            title = `${label} · ${info?.hint ? t(info.hint) : t("This harness does not report plan usage.")}`;
          } else {
            valueText = "…";
            title = `${label} · ${t("Loading…")}`;
          }

          return (
            <span
              key={entry.id}
              title={title}
              className={`inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-muted transition-colors hover:bg-elevated hover:text-text ${
                first || isApi ? "shrink-0" : "min-w-0"
              }`}
            >
              <HarnessGlyph engine={entry.id} size={11} />
              <span className={first || isApi ? "whitespace-nowrap" : "truncate"}>{valueText}</span>
            </span>
          );
        })}
      </div>
      {probeIds.length > 0 && (
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          title={t("Refresh plan usage")}
          aria-label={t("Refresh plan usage")}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-faint transition-colors hover:bg-elevated hover:text-text disabled:opacity-50"
        >
          <RefreshCw size={11} className={loading ? "animate-spin" : ""} aria-hidden />
        </button>
      )}
    </div>
  );
}
