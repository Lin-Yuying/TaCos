"use client";

import type { AgentUsageSummary } from "@/lib/agent-usage";
import { formatTokens } from "@/lib/agent-usage.shared";
import { useT } from "@/components/i18n-context";

// #79: token usage is observe-only. No dollar amounts, no price table, no budget controls.
export function AgentUsageSection({ usage }: { usage: AgentUsageSummary }) {
  const t = useT();
  const totals = usage.totals;
  return (
    <section className="space-y-3" data-testid="agent-usage">
      <p className="max-w-[58ch] text-small leading-relaxed text-faint">
        {t("Tokens the harnesses and the built-in API agent reported in the last 30 days. Usage never stops a run, and TaCos never shows a price or a budget.")}
      </p>
      <div className="grid grid-cols-2 gap-2.5 @md:grid-cols-4" data-testid="agent-usage-totals">
        {(
          [
            ["Input", totals.inputTokens],
            ["Output", totals.outputTokens],
            ["Cached", totals.cachedTokens],
            ["Reasoning", totals.reasoningTokens],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border bg-bg px-3.5 py-2.5">
            <div className="text-meta font-medium text-faint">{t(label)}</div>
            <div className="mt-1 text-title font-semibold tabular-nums text-text">{formatTokens(value)}</div>
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-border bg-bg p-1.5">
        <div className="flex items-center gap-2 border-b border-border-soft px-3 py-2 text-meta font-medium text-faint">
          <span className="flex-1">{t("Agent")}</span>
          <span className="w-14 text-right">{t("Runs")}</span>
          <span className="w-24 text-right">{t("Tokens")}</span>
        </div>
        {usage.byAgent.length === 0 && <p className="px-3 py-3 text-small text-faint">{t("No usage recorded yet.")}</p>}
        <div className="mt-1 space-y-0.5">
        {usage.byAgent.map((row) => (
          <div key={row.agentId ?? "direct"} className="flex items-center gap-2 rounded-[8px] px-3 py-2 text-small transition-colors hover:bg-surface">
            <span className="min-w-0 flex-1 truncate text-text">
              {row.agentName === "Direct chat" ? t("Direct chat") : row.agentName === "Agent" ? t("Agent") : row.agentName}
            </span>
            <span className="w-14 text-right tabular-nums text-muted">{row.runs}</span>
            <span className="w-24 text-right tabular-nums text-text">
              {formatTokens(row.usage.totalTokens)}
            </span>
          </div>
        ))}
        </div>
      </div>
      {usage.byTask.length > 0 && (
        <div className="rounded-xl border border-border bg-bg p-1.5" data-testid="agent-usage-tasks">
          <div className="flex items-center gap-2 border-b border-border-soft px-3 py-2 text-meta font-medium text-faint">
            <span className="flex-1">{t("Task")}</span>
            <span className="w-24 text-right">{t("Tokens")}</span>
          </div>
          <div className="mt-1 space-y-0.5">
          {usage.byTask.map((row) => (
            <div key={row.issueId} className="flex items-center gap-2 rounded-[8px] px-3 py-2 text-small transition-colors hover:bg-surface">
              <span className="min-w-0 flex-1 truncate text-text">
                {row.task ? (
                  <>
                    <span className="font-mono text-meta tabular-nums text-faint">{row.task}</span>
                    {" · "}
                  </>
                ) : (
                  ""
                )}
                {row.title}
              </span>
              <span className="w-24 text-right tabular-nums text-text">
                {formatTokens(row.usage.totalTokens)}
              </span>
            </div>
          ))}
          </div>
        </div>
      )}
      {usage.byDay.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="agent-usage-days">
          {usage.byDay.map((row) => (
            <span key={row.date} className="inline-flex h-[19px] items-center rounded-[5px] px-1.5 whitespace-nowrap border border-border text-caption tabular-nums text-muted">
              {row.date} · {formatTokens(row.usage.totalTokens)}
            </span>
          ))}
        </div>
      )}
      {usage.byModel.length > 0 && (
        <div data-testid="agent-usage-models" className="flex flex-wrap gap-1.5">
          {usage.byModel.map((row) => (
            <span
              key={`${row.engine}|${row.model}`}
              className="inline-flex h-[19px] items-center rounded-[5px] px-1.5 whitespace-nowrap border border-border text-caption tabular-nums text-muted"
            >
              {row.engine} · {row.model} · {formatTokens(row.usage.totalTokens)}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
