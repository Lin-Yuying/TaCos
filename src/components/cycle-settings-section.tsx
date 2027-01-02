"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { useT, useLocale } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import {
  CYCLE_COOLDOWN_RANGE,
  CYCLE_START_DAYS,
  CYCLE_UPCOMING_RANGE,
  CYCLE_WEEK_RANGE,
} from "@/lib/constants";
import type { CycleSettings, CycleSummary } from "@/lib/planning/cycles";
import { formatDayRange, todayDay } from "@/lib/planning/dates";
import { ProgressBar, quietButton } from "@/components/planning-ui";
import { saveCycleSettingsAction } from "@/app/planning-actions";

/**
 * Settings › Cycles. One workspace-level configuration (plan decision 1). The form keeps
 * a local copy and writes the whole configuration at once; saving also runs the lazy
 * lifecycle so upcoming cycles appear immediately.
 */
export function CycleSettingsSection({
  workspaceId,
  settings,
  cycles,
  isAdmin,
}: {
  workspaceId: string;
  settings: CycleSettings;
  cycles: CycleSummary[];
  isAdmin: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [durationWeeks, setDurationWeeks] = useState(settings.durationWeeks);
  const [startDay, setStartDay] = useState(settings.startDay);
  const [cooldownWeeks, setCooldownWeeks] = useState(settings.cooldownWeeks);
  const [upcomingCount, setUpcomingCount] = useState(settings.upcomingCount);
  const [autoAdd, setAutoAdd] = useState(settings.autoAdd);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty =
    enabled !== settings.enabled ||
    durationWeeks !== settings.durationWeeks ||
    startDay !== settings.startDay ||
    cooldownWeeks !== settings.cooldownWeeks ||
    upcomingCount !== settings.upcomingCount ||
    autoAdd !== settings.autoAdd;
  const today = todayDay();
  const preview = cycles
    .filter((cycle) => cycle.endsAt >= today)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, Math.max(3, upcomingCount + 1));

  async function save() {
    setSaving(true);
    setError(null);
    const result = await saveCycleSettingsAction(workspaceId, {
      enabled,
      durationWeeks,
      startDay,
      cooldownWeeks,
      upcomingCount,
      autoAdd,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setEnabled(result.data.enabled);
    setDurationWeeks(result.data.durationWeeks);
    setStartDay(result.data.startDay);
    setCooldownWeeks(result.data.cooldownWeeks);
    setUpcomingCount(result.data.upcomingCount);
    setAutoAdd(result.data.autoAdd);
    setSaved(true);
    router.refresh();
  }

  return (
    <div className="space-y-3" data-testid="cycle-settings">
      <div className="space-y-2.5">
        <div>
          <p className="max-w-[58ch] text-small leading-relaxed text-faint">
            {t("Time-box work in a shared cycle. Upcoming cycles are created ahead of time; this server runs no background job, so the schedule is filled the next time someone opens Planning.")}
          </p>
        </div>
        <label className="flex items-center gap-2 text-body">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!isAdmin}
            onChange={(event) => setEnabled(event.target.checked)}
            className="size-3.5 accent-[var(--color-text)]"
            data-testid="cycle-settings-enabled"
          />
          {t("Enable cycles")}
        </label>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {(() => {
          const disabled = !isAdmin || !enabled;
          const triggerCls = `flex h-[34px] w-full items-center justify-between gap-2 rounded-lg border border-border bg-bg px-2.5 text-left text-small tabular-nums text-text transition-[color,background-color,border-color,scale] duration-120 ease-out hover:border-border-strong hover:bg-surface active:enabled:scale-[0.98] ${disabled ? "pointer-events-none opacity-50" : ""}`;
          const startDayLabel = CYCLE_START_DAYS.find((day) => day.value === startDay)?.label ?? "Monday";
          return (
            <>
              <div className="space-y-1">
                <span className="block text-small font-medium text-muted">{t("Cycle length")}</span>
                <Menu width={160} ariaLabel={t("Cycle length")} className="block w-full" triggerClassName={triggerCls}
                  trigger={<span data-testid="cycle-duration" className="flex w-full items-center justify-between"><span className="truncate">{t("{count} weeks", { count: durationWeeks })}</span><ChevronDown size={13} className="shrink-0 text-faint" aria-hidden /></span>}>
                  {(close) => Array.from({ length: CYCLE_WEEK_RANGE.max - CYCLE_WEEK_RANGE.min + 1 }, (_, index) => CYCLE_WEEK_RANGE.min + index).map((weeks) => (
                    <MenuItem key={weeks} active={weeks === durationWeeks} onSelect={() => { setDurationWeeks(weeks); close(); }}>
                      <span className="tabular-nums">{t("{count} weeks", { count: weeks })}</span>
                    </MenuItem>
                  ))}
                </Menu>
              </div>
              <div className="space-y-1">
                <span className="block text-small font-medium text-muted">{t("Start day")}</span>
                <Menu width={160} ariaLabel={t("Start day")} className="block w-full" triggerClassName={triggerCls}
                  trigger={<span data-testid="cycle-start-day" className="flex w-full items-center justify-between"><span className="truncate">{t(startDayLabel)}</span><ChevronDown size={13} className="shrink-0 text-faint" aria-hidden /></span>}>
                  {(close) => CYCLE_START_DAYS.map((day) => (
                    <MenuItem key={day.value} active={day.value === startDay} onSelect={() => { setStartDay(day.value); close(); }}>
                      {t(day.label)}
                    </MenuItem>
                  ))}
                </Menu>
              </div>
              <div className="space-y-1">
                <span className="block text-small font-medium text-muted">{t("Cooldown")}</span>
                <Menu width={160} ariaLabel={t("Cooldown")} className="block w-full" triggerClassName={triggerCls}
                  trigger={<span data-testid="cycle-cooldown" className="flex w-full items-center justify-between"><span className="truncate">{cooldownWeeks === 0 ? t("None") : t("{count} weeks", { count: cooldownWeeks })}</span><ChevronDown size={13} className="shrink-0 text-faint" aria-hidden /></span>}>
                  {(close) => Array.from({ length: CYCLE_COOLDOWN_RANGE.max + 1 }, (_, index) => index).map((weeks) => (
                    <MenuItem key={weeks} active={weeks === cooldownWeeks} onSelect={() => { setCooldownWeeks(weeks); close(); }}>
                      <span className="tabular-nums">{weeks === 0 ? t("None") : t("{count} weeks", { count: weeks })}</span>
                    </MenuItem>
                  ))}
                </Menu>
              </div>
              <div className="space-y-1">
                <span className="block text-small font-medium text-muted">{t("Upcoming cycles")}</span>
                <Menu width={160} ariaLabel={t("Upcoming cycles")} className="block w-full" triggerClassName={triggerCls}
                  trigger={<span data-testid="cycle-upcoming" className="flex w-full items-center justify-between"><span className="truncate">{upcomingCount === 1 ? t("1 cycle") : t("{count} cycles", { count: upcomingCount })}</span><ChevronDown size={13} className="shrink-0 text-faint" aria-hidden /></span>}>
                  {(close) => Array.from({ length: CYCLE_UPCOMING_RANGE.max + 1 }, (_, index) => index).map((count) => (
                    <MenuItem key={count} active={count === upcomingCount} onSelect={() => { setUpcomingCount(count); close(); }}>
                      <span className="tabular-nums">{count === 1 ? t("1 cycle") : t("{count} cycles", { count })}</span>
                    </MenuItem>
                  ))}
                </Menu>
              </div>
            </>
          );
        })()}
      </div>

      <label className="flex items-start gap-2 text-body">
        <input
          type="checkbox"
          checked={autoAdd}
          disabled={!isAdmin || !enabled}
          onChange={(event) => setAutoAdd(event.target.checked)}
          className="mt-1 size-3.5 accent-[var(--color-text)]"
          data-testid="cycle-auto-add"
        />
        <span>
          <span className="font-medium">{t("Add active tasks without a cycle to the current one")}</span>
          <span className="mt-1 block max-w-[58ch] text-pretty text-small leading-relaxed text-faint">
            {t("Off by default: an opt-in never silently changes a plan. When on, todo and in-progress tasks that already exist join the current cycle. Done and canceled tasks never do.")}
          </span>
        </span>
      </label>

      {preview.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border bg-bg">
          <div className="border-b border-border px-3.5 py-2 text-small font-medium text-muted">
            {t("Scheduled cycles")}
          </div>
          <div className="space-y-0.5 p-1.5">
            {preview.map((cycle) => {
              const displayName = /^Cycle (\d+)$/.test(cycle.name)
                ? t("Cycle {n}", { n: cycle.name.slice(6) })
                : cycle.name;
              return (
              <Link
                key={cycle.id}
                href={`/${workspaceId}/planning?tab=cycles&cycle=${cycle.id}`}
                className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-small transition-colors hover:bg-surface"
              >
                <span className="w-20 shrink-0 font-medium tabular-nums text-text">{displayName}</span>
                <span className="shrink-0 tabular-nums text-faint">
                  {formatDayRange(cycle.startsAt, cycle.endsAt, locale)}
                </span>
                <ProgressBar percent={cycle.progress.percent} className="ml-auto max-w-[140px] flex-1" />
                <span className="w-10 shrink-0 text-right text-caption text-faint tabular-nums">
                  {cycle.progress.done}/{cycle.progress.total - cycle.progress.canceled}
                </span>
              </Link>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {isAdmin ? (
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small font-medium transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out active:enabled:scale-[0.98] disabled:opacity-50 ${
              dirty
                ? "bg-accent text-white hover:bg-accent-hover"
                : "border border-border bg-bg text-text hover:bg-active"
            }`}
            data-testid="cycle-save"
          >
            {saving ? t("Saving…") : t("Save cycles")}
          </button>
        ) : (
          <span className="text-small text-faint">{t("Only workspace admins can change cycle settings.")}</span>
        )}
        {enabled && (
          <Link href={`/${workspaceId}/planning?tab=cycles`} className={quietButton}>
            {t("Open Planning")}
          </Link>
        )}
        {saved && !saving && <span className="text-small text-muted">{t("Cycles saved.")}</span>}
        {error && (
          <span role="alert" className="text-small text-danger">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}
