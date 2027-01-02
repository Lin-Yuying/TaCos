"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bookmark, Box, Calendar, ChevronDown, Download, Ellipsis, Link2, ListFilter, RotateCcw, User, type LucideIcon } from "lucide-react";
import { useLocale, useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { ICON_BTN as PAGE_ICON_BTN, PageHead, type PageTab } from "@/components/ui/page-head";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import { useDetailSource } from "@/components/detail-navigation";
import { CHIP, NARROW_PAGE, SEC, SEC_TITLE, SEGMENTED, segment } from "@/lib/page-chrome";
import { addDays, formatDay } from "@/lib/planning/dates";
import {
  formatInsightDays,
  insightQuery,
  type InsightSavedConfig,
  type InsightStatusFilter,
  type InsightData,
  type InsightTab,
  INSIGHT_TABS,
} from "@/lib/insights.shared";
import { saveInsightViewAction } from "@/app/insight-actions";
import { Modal } from "@/components/ui/modal";
import {
  AgentPanel,
  AutomationPanel,
  CyclePanel,
  DataNotes,
  MilestonePanel,
  ProjectPanel,
  TaskTable,
} from "@/components/insights/insights-panels";
import {
  BurnupChart,
  ScatterChart,
  ThroughputChart,
  WorkloadChart,
} from "@/components/insights/insights-charts";
import { EmptyNote, MetricCard, Section } from "@/components/insights/insights-ui";

type ProjectOption = { id: string; name: string; color: string; icon: string | null };
type MemberOption = { id: string; displayName: string; avatar: string | null };
type LabelOption = { id: string; name: string; color: string };

const RANGE_WEEKS = [4, 8, 12];

type InsightChart = "output" | "time" | "total" | "workload" | "projects";
const CHARTS: Array<{ id: InsightChart; label: string; title: string }> = [
  { id: "output", label: "Delivered", title: "Tasks completed per week" },
  { id: "time", label: "Time", title: "Cycle time vs lead time" },
  { id: "total", label: "Cumulative", title: "Burn-up" },
  { id: "workload", label: "Workload", title: "Workload" },
  { id: "projects", label: "Projects", title: "Projects" },
];

const TABLE_CELL = "border-b border-border px-2 py-1.5 text-left font-normal first:pl-0 last:pr-0";

function ChartTable({ head, rows }: { head: string[]; rows: Array<Array<string | number>> }) {
  return (
    <div className="overflow-x-auto" data-testid="insight-chart-table">
      <table className="w-full text-small tabular-nums">
        <thead className="text-faint">
          <tr>
            {head.map((cell) => (
              <th key={cell} className={TABLE_CELL}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) => (
                <td key={column} className={TABLE_CELL}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// A filter chip over a native select: the first option names the field while nothing is picked.
function ChipSelect({
  icon: Icon,
  active,
  value,
  onChange,
  label,
  testId,
  children,
}: {
  icon?: LucideIcon;
  active: boolean;
  value: string;
  onChange: (value: string) => void;
  label: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <label className={`${CHIP} relative flex w-full ${active ? "border-border-strong text-text" : ""}`}>
      {Icon ? <Icon size={14} /> : null}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 appearance-none bg-transparent text-small outline-none"
        data-testid={testId}
      >
        {children}
      </select>
    </label>
  );
}

const STATUS_OPTIONS: Array<{ value: InsightStatusFilter; label: string }> = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "done", label: "Completed" },
  { value: "canceled", label: "Canceled" },
];

export function InsightsView({
  workspaceId,
  data,
  projects,
  members,
  labels,
  defaults,
  savedViews,
  activeView,
  tab,
  previousCompleted,
  currentUserId,
}: {
  workspaceId: string;
  data: InsightData;
  tab: InsightTab;
  /** Completed in the range just before this one, same length and filters (Overview). */
  previousCompleted: number | null;
  currentUserId: string;
  projects: ProjectOption[];
  members: MemberOption[];
  labels: LabelOption[];
  defaults: InsightSavedConfig;
  savedViews: { id: string; name: string }[];
  activeView: { id: string; name: string } | null;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [chart, setChart] = useState<InsightChart>("output");
  const [chartView, setChartView] = useState<"chart" | "table">("chart");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  useDetailSource("task", data.rows.map((row) => row.id));
  const filters = data.filters;
  const metrics = data.metrics;
  const exportHref = `/${workspaceId}/insights/export?${insightQuery(filters)}`;

  function navigate(next: InsightSavedConfig) {
    const params = new URLSearchParams();
    params.set("from", next.from);
    params.set("to", next.to);
    if (next.projectId) params.set("project", next.projectId);
    if (next.assigneeId) params.set("assignee", next.assigneeId);
    if (next.label) params.set("label", next.label);
    if (next.status !== "all") params.set("status", next.status);
    if (tab !== "overview") params.set("tab", tab);
    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  }

  async function copyLink() {
    const url = `${window.location.origin}${pathname}?${insightQuery(filters)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
    window.setTimeout(() => setCopyState("idle"), 2200);
  }

  const patch = (change: Partial<InsightSavedConfig>) => navigate({ ...filters, ...change });
  const hasFilters = Boolean(
    filters.projectId || filters.assigneeId || filters.label || filters.status !== "all"
  );
  const isDefaultRange = filters.from === defaults.from && filters.to === defaults.to;
  const presetWeeks = RANGE_WEEKS.find(
    (count) => filters.to === defaults.to && filters.from === addDays(defaults.to, -(count * 7 - 1))
  );
  const rangeLabel = presetWeeks
    ? t("Last {count} weeks", { count: presetWeeks })
    : `${formatDay(filters.from, locale)} – ${formatDay(filters.to, locale)}`;
  const activeChart = CHARTS.find((entry) => entry.id === chart) ?? CHARTS[0];
  const empty =
    data.rowTotal === 0 &&
    metrics.created === 0 &&
    metrics.completed === 0 &&
    metrics.canceled === 0 &&
    metrics.wip === 0;

  const reviewDecisions = useMemo(
    () => metrics.reviewApprovals + metrics.reviewChanges,
    [metrics.reviewApprovals, metrics.reviewChanges]
  );

  const tabHref = (id: InsightTab) => `${pathname}?${insightQuery(filters)}${id === "overview" ? "" : `&tab=${id}`}`;
  const tabs: PageTab[] = INSIGHT_TABS.map((entry) => ({ label: t(entry.label), href: tabHref(entry.id), on: tab === entry.id }));
  const TB = "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-active hover:text-text [&_svg]:size-3.5";
  const scopeLabel = hasFilters ? t("Filtered tasks") : t("All visible tasks");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="insights-page">
      <PageHead
        title={t("Insights")}
        tabs={tabs}
        actions={
          <>
            <a href={exportHref} download aria-label={t("Export CSV")} title={t("Export CSV")} className={`${TB} max-[900px]:w-[30px] max-[900px]:justify-center max-[900px]:px-0`} data-testid="insight-export-csv"><Download aria-hidden /><span className="max-[900px]:hidden">{t("Export CSV")}</span></a>
            <Menu width={220} align="right" ariaLabel={t("More")} triggerClassName={PAGE_ICON_BTN} trigger={<Ellipsis aria-hidden />}>
              {(close) => (
                <>
                  <MenuItem onSelect={() => { close(); setSaveError(null); setSaveOpen(true); }}><Bookmark size={14} aria-hidden />{t("Save view")}</MenuItem>
                  <MenuItem onSelect={() => { close(); void copyLink(); }}><Link2 size={14} aria-hidden />{copyState === "copied" ? t("Copied") : t("Copy link")}</MenuItem>
                </>
              )}
            </Menu>
            {copyState === "error" ? <span className="text-caption text-danger" role="alert">{t("Could not copy. Copy the address bar.")}</span> : null}
          </>
        }
        tabsRight={
          <div className="flex items-center gap-0.5 sm:gap-1" data-testid="insight-filters">
            <Menu width={240} align="right" ariaLabel={t("Date range")} triggerClassName={`${TB} max-[640px]:w-[30px] max-[640px]:justify-center max-[640px]:px-0`}
              trigger={<span className="inline-flex items-center gap-1.5" title={rangeLabel} data-testid="insight-range"><Calendar aria-hidden /><span className="max-[640px]:hidden">{rangeLabel}</span><ChevronDown size={12} className="text-faint max-[640px]:hidden" aria-hidden /></span>}>
              {(close) => (
                <div className="space-y-1">
                  {RANGE_WEEKS.map((count) => (
                    <MenuItem key={count} active={presetWeeks === count} onSelect={() => { close(); patch({ from: addDays(defaults.to, -(count * 7 - 1)), to: defaults.to }); }}>
                      <span data-testid={`insight-range-${count}`}>{t("Last {count} weeks", { count })}</span>
                    </MenuItem>
                  ))}
                  <div className="grid grid-cols-2 gap-1.5 border-t border-border px-2 pb-1 pt-2">
                    <label className="flex min-w-0 flex-col gap-0.5 text-caption text-faint">
                      {t("From")}
                      <input type="date" value={filters.from} onChange={(event) => patch({ from: event.target.value || filters.from })}
                        className="h-[30px] min-w-0 rounded-lg border border-border bg-bg px-1.5 text-small tabular-nums text-text" data-testid="insight-date-from" />
                    </label>
                    <label className="flex min-w-0 flex-col gap-0.5 text-caption text-faint">
                      {t("To")}
                      <input type="date" value={filters.to} onChange={(event) => patch({ to: event.target.value || filters.to })}
                        className="h-[30px] min-w-0 rounded-lg border border-border bg-bg px-1.5 text-small tabular-nums text-text" data-testid="insight-date-to" />
                    </label>
                  </div>
                  <p className="px-2 pb-1 text-caption text-faint" data-testid="insight-timezone">{t("Days use {zone}", { zone: data.range.timeZone })}</p>
                </div>
              )}
            </Menu>
            <Menu width={260} align="right" ariaLabel={t("Which tasks")} triggerClassName={`${TB} max-[640px]:w-[30px] max-[640px]:justify-center max-[640px]:px-0 ${hasFilters ? "bg-elevated text-text" : ""}`}
              trigger={<span className="inline-flex items-center gap-1.5" title={scopeLabel} data-testid="insight-scope"><ListFilter aria-hidden /><span className="max-[640px]:hidden">{scopeLabel}</span><ChevronDown size={12} className="text-faint max-[640px]:hidden" aria-hidden /></span>}>
              {(close) => (
                <div className="space-y-2 p-1.5">
                  <ChipSelect icon={Box} label={t("Project")} active={Boolean(filters.projectId)} value={filters.projectId ?? ""} onChange={(value) => patch({ projectId: value || null })} testId="insight-project-filter">
                    <option value="">{t("All projects")}</option>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </ChipSelect>
                  <ChipSelect icon={User} label={t("Assignee")} active={Boolean(filters.assigneeId)} value={filters.assigneeId ?? ""} onChange={(value) => patch({ assigneeId: value || null })} testId="insight-assignee-filter">
                    <option value="">{t("All assignees")}</option>
                    {members.map((member) => <option key={member.id} value={member.id}>{member.displayName}</option>)}
                  </ChipSelect>
                  <ChipSelect label={t("Label")} active={Boolean(filters.label)} value={filters.label} onChange={(value) => patch({ label: value })} testId="insight-label-filter">
                    <option value="">{t("All labels")}</option>
                    {labels.map((label) => <option key={label.id} value={label.name}>{label.name}</option>)}
                  </ChipSelect>
                  <ChipSelect label={t("Status")} active={filters.status !== "all"} value={filters.status} onChange={(value) => patch({ status: value as InsightStatusFilter })} testId="insight-status-filter">
                    {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
                  </ChipSelect>
                  {hasFilters || !isDefaultRange ? (
                    <button type="button" onClick={() => { close(); navigate(defaults); }} className={`${TB} w-full justify-center`} data-testid="insight-reset-filters"><RotateCcw aria-hidden />{t("Reset filters")}</button>
                  ) : null}
                </div>
              )}
            </Menu>
            <Menu width={240} align="right" ariaLabel={t("Saved views")} triggerClassName={`${TB} max-[900px]:w-[30px] max-[900px]:justify-center max-[900px]:px-0 ${activeView ? "bg-elevated text-text" : ""}`}
              trigger={<span className="inline-flex items-center gap-1.5" title={activeView ? activeView.name : t("Saved views")} data-testid="insight-saved-views-open"><Bookmark aria-hidden /><span className="max-[900px]:hidden">{activeView ? activeView.name : t("Saved views")}</span></span>}>
              {(close) => (
                <div data-testid="insight-saved-views">
                  {savedViews.length === 0 ? (
                    <p className="px-2 py-1.5 text-small text-faint">{t("No saved views yet.")}</p>
                  ) : (
                    savedViews.map((view) => (
                      <Link key={view.id} href={`${pathname}?viewId=${view.id}`} onClick={close} data-testid={`insight-saved-view-${view.id}`}
                        aria-current={activeView?.id === view.id ? "page" : undefined}
                        className={`block truncate rounded-[7px] px-2 py-1.5 text-body transition-colors hover:bg-active ${activeView?.id === view.id ? "bg-active" : ""}`}>
                        {view.name}
                      </Link>
                    ))
                  )}
                  {activeView ? (
                    <button type="button" onClick={() => { close(); startTransition(() => { router.replace(`${pathname}?${insightQuery(filters)}`, { scroll: false }); }); }}
                      className="mt-1 w-full border-t border-border px-2 py-1.5 text-left text-small text-muted hover:text-text" data-testid="insight-clear-view">
                      {t("Clear view")}
                    </button>
                  ) : null}
                </div>
              )}
            </Menu>
          </div>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {pending ? (
          <div className="mx-4 mt-4 animate-pulse rounded-lg border border-border bg-surface px-3 py-2 text-small text-muted sm:mx-6" data-testid="insight-loading" role="status">
            {t("Loading the selected range…")}
          </div>
        ) : null}
        {tab === "overview" && (
          <OverviewTab data={data} empty={empty} previousCompleted={previousCompleted} rangeLabel={presetWeeks ? t("{count} weeks", { count: presetWeeks }) : null}
            currentUserId={currentUserId} onReset={() => navigate(defaults)} />
        )}
        {tab === "agents" && <AgentsTab data={data} currentUserId={currentUserId} rangeLabel={rangeLabel} onReset={() => navigate(defaults)} />}
        {tab === "projects" && (
          <div className={`${NARROW_PAGE} max-w-[980px]`}>
            <Section title={t("Projects")} caption={t("Created, completed and still open per project")} testId="insight-projects-section">
              <ProjectPanel rows={data.projects} onPickProject={(id) => patch({ projectId: id })} />
            </Section>
            <div className="grid gap-3 @4xl:grid-cols-2">
              <Section title={t("Cycles")} caption={t("Cycles that overlap this range")} testId="insight-cycles-section"><CyclePanel rows={data.cycles} /></Section>
              <Section title={t("Milestones")} caption={t("Target dates and current progress")} testId="insight-milestones-section"><MilestonePanel rows={data.milestones} /></Section>
            </div>
            <Section title={t("Automations")} caption={t("Rule runs in this range")} testId="insight-automations-section"><AutomationPanel panel={data.automations} /></Section>
          </div>
        )}
        {tab === "table" && (
          <div className={`${NARROW_PAGE} max-w-[980px]`}>
            <DataNotes data={data} />
            <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2.5" data-testid="insight-metrics">
              <MetricCard label={t("Completed")} value={String(metrics.completed)} caption={t("{rate} per week", { rate: metrics.throughputPerWeek.toFixed(1) })} testId="insight-metric-completed" />
              <MetricCard label={t("WIP")} value={String(metrics.wip)} caption={t("{count} blocked", { count: metrics.blockedActive })} testId="insight-metric-wip" />
              <MetricCard label={t("Lead time")} value={formatInsightDays(metrics.leadTimeDays)} caption={t("median · {count} tasks", { count: metrics.leadSample })} testId="insight-metric-lead-time" />
              <MetricCard label={t("Created")} value={String(metrics.created)} caption={t("{count} subtasks", { count: metrics.subtaskCreated })} testId="insight-metric-created" />
              <MetricCard label={t("Canceled")} value={String(metrics.canceled)} caption={t("Excluded from time measures")} testId="insight-metric-canceled" />
              <MetricCard label={t("Review decisions")} value={String(reviewDecisions)} caption={t("{done} of {total} completed with an agent", { done: metrics.delegatedCompleted, total: metrics.completed })} testId="insight-metric-reviews" />
            </div>
            <section className={SEC} data-testid={`insight-chart-${chart}`}>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className={`${SEC_TITLE} min-w-0 flex-1`}>{t(activeChart.title)}</h2>
                <div className={SEGMENTED} role="group" aria-label={t("Chart")}>
                  {CHARTS.filter((entry) => entry.id !== "projects").map((entry) => (
                    <button key={entry.id} type="button" onClick={() => setChart(entry.id)} aria-pressed={chart === entry.id} className={segment(chart === entry.id)} data-testid={`insight-chart-tab-${entry.id}`}>
                      {t(entry.label)}
                    </button>
                  ))}
                </div>
                <div className={SEGMENTED} role="group" aria-label={t("View as")}>
                  {(["chart", "table"] as const).map((mode) => (
                    <button key={mode} type="button" onClick={() => setChartView(mode)} aria-pressed={chartView === mode} className={segment(chartView === mode)} data-testid={`insight-view-${mode}`}>
                      {mode === "chart" ? t("Chart") : t("Table")}
                    </button>
                  ))}
                </div>
              </div>
              {chartView === "chart" ? (
                <>
                  {chart === "output" ? <ThroughputChart weeks={data.weeks} /> : null}
                  {chart === "time" ? <ScatterChart rows={data.rows} /> : null}
                  {chart === "total" ? <BurnupChart points={data.burnup} /> : null}
                  {chart === "workload" ? <WorkloadChart rows={data.workload} /> : null}
                </>
              ) : (
                <>
                  {chart === "output" ? <ChartTable head={[t("Week"), t("Created"), t("Completed"), t("Canceled")]} rows={data.weeks.map((week) => [formatDay(week.weekStart, locale), week.created, week.completed, week.canceled])} /> : null}
                  {chart === "time" ? <ChartTable head={[t("Task"), t("Cycle time"), t("Lead time")]} rows={data.rows.filter((row) => row.completedInRange).map((row) => [row.title, formatInsightDays(row.cycleDays), formatInsightDays(row.leadDays)])} /> : null}
                  {chart === "total" ? <ChartTable head={[t("Date"), t("Created"), t("Completed"), t("Canceled")]} rows={data.burnup.map((point) => [formatDay(point.day, locale), point.scope, point.completed, point.canceled])} /> : null}
                  {chart === "workload" ? <ChartTable head={[t("Assignee"), t("Active"), t("Completed")]} rows={data.workload.map((row) => [row.name, row.active, row.completed])} /> : null}
                </>
              )}
            </section>
            <Section title={t("Tasks")} caption={t("{count} tasks in the report", { count: data.rowTotal })} testId="insight-tasks-section"
              action={<span className="text-caption text-faint">{scopeLabel}</span>}>
              <TaskTable rows={data.rows} rowTotal={data.rowTotal} onPickProject={(id) => patch({ projectId: id })} />
            </Section>
            <Section title={t("Agents")} caption={t("Delegation, runs and reported tokens")} testId="insight-agents-section"><AgentPanel panel={data.agents} /></Section>
            <p className="max-w-[65ch] text-small leading-relaxed text-faint">
              {t("Sub-tasks are counted as separate tasks. Lead time runs from creation, cycle time from the first In Progress, and canceled tasks are left out of both.")}
            </p>
            {data.rows.length === 0 && !empty ? <EmptyNote testId="insight-table-note">{t("No task rows to list.")}</EmptyNote> : null}
          </div>
        )}
      </div>

      <Modal open={saveOpen} onClose={() => setSaveOpen(false)} title={t("Save as workspace view")}>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (!saveName.trim() || saving) return;
            setSaving(true);
            setSaveError(null);
            const result = await saveInsightViewAction(workspaceId, {
              name: saveName,
              config: filters,
            });
            setSaving(false);
            if (!result.ok) {
              setSaveError(result.error);
              return;
            }
            setSaveOpen(false);
            setSaveName("");
            startTransition(() => {
              router.replace(`${pathname}?viewId=${result.data.id}`, { scroll: false });
            });
          }}
          data-testid="insight-save-form"
        >
          <h2 className="text-title font-semibold">{t("Save as workspace view")}</h2>
          <p className="mt-1 text-small text-muted">
            {t("Every member of this workspace can open this report. Guests cannot.")}
          </p>
          <label className="mt-3 flex flex-col gap-1 text-small text-muted">
            {t("View name")}
            <input
              value={saveName}
              onChange={(event) => setSaveName(event.target.value)}
              maxLength={80}
              autoFocus
              className="h-[34px] rounded-lg px-2.5 border border-border-strong bg-bg text-body text-text"
              data-testid="insight-view-name"
            />
          </label>
          {saveError ? (
            <p className="mt-2 text-small text-danger" role="alert" data-testid="insight-save-error">
              {saveError}
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setSaveOpen(false)}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border bg-bg text-text hover:bg-active"
            >
              {t("Cancel")}
            </button>
            <button
              type="submit"
              disabled={!saveName.trim() || saving}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="insight-save-submit"
            >
              {saving ? t("Saving…") : t("Save")}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

const KPI_GRID = "grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-border-soft";
const KPI_CELL = "min-w-0 border-l border-border-soft px-3.5 py-3.5 sm:px-4 first:border-l-0 max-lg:[&:nth-child(odd)]:border-l-0 max-lg:[&:nth-child(n+3)]:border-t";
const PANEL = "flex min-w-0 flex-col gap-2.5 rounded-xl border border-border-soft px-4 py-3.5";

function Kpi({ label, value, unit, caption, testId }: { label: string; value: string; unit?: string; caption: string; testId: string }) {
  return (
    <div className={KPI_CELL} data-testid={testId}>
      <div className="text-meta font-medium text-faint">{label}</div>
      <div className="mt-1 whitespace-nowrap text-heading font-semibold tabular-nums">{value}{unit && value !== "—" ? <small className={`${unit === "%" || unit === "K" || unit === "M" ? "ml-0.5" : "ml-1"} text-body font-normal text-muted`}>{unit}</small> : null}</div>
      <div className="mt-0.5 text-meta tabular-nums text-muted">{caption}</div>
    </div>
  );
}

const oneDecimal = (value: number | null) => (value === null ? "—" : value.toFixed(1));

/** design-final p13/01: four measures, completed per week, and who holds active work. */
function OverviewTab({ data, empty, previousCompleted, rangeLabel, currentUserId, onReset }: {
  data: InsightData;
  empty: boolean;
  previousCompleted: number | null;
  rangeLabel: string | null;
  currentUserId: string;
  onReset: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const metrics = data.metrics;
  if (empty) {
    return (
      <div className="mx-auto mt-[170px] max-w-[420px] px-6 text-center" data-testid="insight-empty">
        <h2 className="text-lead font-semibold text-text">{t("No tasks match this range and filter.")}</h2>
        <p className="mt-1.5 text-pretty text-body text-muted">{t("Widen the date range, clear a filter, or reset to the last eight weeks.")}</p>
        <button type="button" onClick={onReset} className="mt-4 h-[30px] rounded-lg px-2.5 text-small text-muted hover:bg-active hover:text-text" data-testid="insight-empty-reset">{t("Reset filters")}</button>
      </div>
    );
  }
  const delta = previousCompleted === null ? null : metrics.completed - previousCompleted;
  const deltaText = delta === null ? t("No earlier range to compare")
    : rangeLabel ? t("{delta} vs previous {range}", { delta: `${delta >= 0 ? "+" : ""}${delta}`, range: rangeLabel })
    : t("{delta} vs the range before", { delta: `${delta >= 0 ? "+" : ""}${delta}` });
  const weeks = data.weeks;
  const top = Math.max(1, ...weeks.map((week) => week.completed)) * 1.1;
  const people = data.workload.filter((row) => row.assigneeId && row.active > 0).slice(0, 6);
  const most = Math.max(1, ...people.map((row) => row.active)) * 1.1;
  const unsized = data.workload.reduce((sum, row) => sum + row.unsizedActive, 0);
  return (
    <div className="flex max-w-[1160px] flex-col gap-4 px-4 pb-8 pt-5 sm:px-6" data-testid="insight-overview">
      <div className={KPI_GRID} data-testid="insight-metrics">
        <Kpi label={t("Completed in range")} value={String(metrics.completed)} caption={deltaText} testId="insight-metric-completed" />
        <Kpi label={t("Cycle time")} value={oneDecimal(metrics.cycleTimeDays)} unit={t("days")} caption={t("Median, start to done")} testId="insight-metric-cycle-time" />
        <Kpi label={t("Review latency")} value={oneDecimal(metrics.reviewLatencyHours)} unit={t("hours")} caption={t("Median wait for a reviewer")} testId="insight-metric-review-latency" />
        <Kpi label={t("Delegation coverage")} value={metrics.delegationCoverage === null ? "—" : String(Math.round(metrics.delegationCoverage * 100))} unit="%" caption={t("Done tasks an agent worked on")} testId="insight-metric-delegation-coverage" />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className={PANEL} data-testid="insight-weekly">
          <h2 className="flex items-center gap-2 text-body font-semibold">{t("Completed per week")}<span className="ml-auto text-small font-normal tabular-nums text-faint">{t("This week {count}", { count: weeks.at(-1)?.completed ?? 0 })}</span></h2>
          <div className="tacos-no-scrollbar -mx-1 overflow-x-auto px-1">
            <div style={{ minWidth: weeks.length > 5 ? `${weeks.length * 60}px` : undefined }}>
              <div className="flex h-[190px] items-end gap-2 border-b border-border pt-2 sm:gap-2.5">
                {weeks.map((week, index) => (
                  <div key={week.weekStart} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={t("{count} completed in the week of {date}", { count: week.completed, date: formatDay(week.weekStart, locale) })}>
                    <span className="text-caption tabular-nums text-faint">{week.completed}</span>
                    <i className={`block w-full max-w-[34px] rounded-t ${index === weeks.length - 1 ? "bg-muted" : "bg-border-strong"}`} style={{ height: `${(week.completed / top) * 100}%` }} />
                  </div>
                ))}
              </div>
              <div className="mt-2 flex gap-1.5">
                {weeks.map((week) => <span key={week.weekStart} className="min-w-0 flex-1 whitespace-nowrap text-center text-caption tabular-nums text-faint">{formatDay(week.weekStart, locale)}</span>)}
              </div>
            </div>
          </div>
        </section>
        <section className={PANEL} data-testid="insight-workload">
          <h2 className="flex items-center gap-2 text-body font-semibold">{t("Workload")}<span className="ml-auto text-small font-normal text-faint">{t("Active tasks")}</span></h2>
          <div className="flex gap-3.5 text-small text-muted">
            <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2 rounded-[2px] bg-[#f2c94c]" />{t("In Progress")}</span>
            <span className="inline-flex items-center gap-1.5"><i className="inline-block size-2 rounded-[2px] bg-[#8a8f98]" />{t("Todo")}</span>
          </div>
          {people.length === 0 ? <p className="text-small text-faint">{t("No one holds active tasks.")}</p> : (
            <div className="flex flex-col gap-3">
              {people.map((row) => (
                <div key={row.assigneeId} className="grid grid-cols-[104px_1fr_28px] items-center gap-2.5 text-body sm:grid-cols-[120px_1fr_32px]" data-testid="insight-workload-row">
                  <span className="flex min-w-0 items-center gap-2 whitespace-nowrap"><AssigneeAvatar displayName={row.name} avatar={row.avatar} size={20} /><span className="truncate">{row.assigneeId === currentUserId ? t("You") : row.name}</span></span>
                  <span className="flex h-2 overflow-hidden rounded bg-elevated" title={t("{progress} In Progress, {todo} Todo", { progress: row.inProgress, todo: row.active - row.inProgress })}>
                    <i className="block h-full bg-[#f2c94c]" style={{ width: `${(row.inProgress / most) * 100}%` }} />
                    <i className="block h-full bg-[#8a8f98]" style={{ width: `${((row.active - row.inProgress) / most) * 100}%` }} />
                  </span>
                  <span className="text-right text-small tabular-nums text-muted">{row.active}</span>
                </div>
              ))}
            </div>
          )}
          {unsized > 0 && <p className="mt-auto text-small tabular-nums text-faint">{t("{count} active tasks have no effort set", { count: unsized })}</p>}
        </section>
      </div>
    </div>
  );
}

const compact = (value: number) => (value >= 1e6 ? (value / 1e6).toFixed(1) : value >= 1e3 ? (value / 1e3).toFixed(1) : String(value));
const compactUnit = (value: number) => (value >= 1e6 ? "M" : value >= 1e3 ? "K" : "");
const minutes = (ms: number | null) => (ms === null ? null : Math.max(1, Math.round(ms / 60_000)));

/** design-final p13/02–03: runs per agent; shared agents with their manager, personal agents as one row. */
function AgentsTab({ data, currentUserId, rangeLabel, onReset }: { data: InsightData; currentUserId: string; rangeLabel: string; onReset: () => void }) {
  const t = useT();
  const panel = data.agents;
  if (panel.table.length === 0) {
    return (
      <div className="mx-auto mt-[170px] max-w-[420px] px-6 text-center" data-testid="insight-agents-empty">
        <h2 className="text-lead font-semibold text-text">{t("No agent runs or token usage in this range")}</h2>
        <p className="mt-1.5 text-pretty text-body text-muted">{t("Assign a task to a shared agent and its runs show up here the next day.")}</p>
        <button type="button" onClick={onReset} className="mt-4 h-[30px] rounded-lg px-2.5 text-small text-muted hover:bg-active hover:text-text" data-testid="insight-agents-reset">{t("Reset filters")}</button>
      </div>
    );
  }
  const rate = panel.agentRuns ? Math.round((panel.agentFailed / panel.agentRuns) * 100) : null;
  const median = minutes(panel.medianDurationMs);
  const TH = "h-10 px-2.5 text-left text-meta font-medium text-faint";
  const TD = "h-11 border-t border-border-soft px-2.5 text-body";
  const NUM = `${TD} whitespace-nowrap text-right tabular-nums`;
  return (
    <div className="flex max-w-[1160px] flex-col gap-4 px-4 pb-8 pt-5 sm:px-6" data-testid="insight-agents">
      <div className={KPI_GRID} data-testid="insight-agent-metrics">
        <Kpi label={t("Agent runs")} value={String(panel.agentRuns)} caption={rangeLabel} testId="insight-agent-runs" />
        <Kpi label={t("Failure rate")} value={rate === null ? "—" : String(rate)} unit="%" caption={t("{count} failed runs", { count: panel.agentFailed })} testId="insight-agent-failure" />
        <Kpi label={t("Median duration")} value={median === null ? "—" : String(median)} unit={t("min")} caption={t("Start to finish")} testId="insight-agent-duration" />
        <Kpi label={t("Tokens")} value={compact(panel.totalTokens)} unit={compactUnit(panel.totalTokens)} caption={t("Input {input} · Output {output}", { input: `${compact(panel.inputTokens)}${compactUnit(panel.inputTokens)}`, output: `${compact(panel.outputTokens)}${compactUnit(panel.outputTokens)}` })} testId="insight-agent-tokens" />
      </div>
      <div className="tacos-no-scrollbar overflow-x-auto rounded-xl border border-border-soft px-1 py-1.5">
        <table className="w-full border-collapse" data-testid="insight-agent-table">
          <thead>
            <tr>
              <th className={TH}>{t("Agent")}</th><th className={TH}>{t("Managed by")}</th><th className={TH}>{t("Harness")}</th>
              <th className={`${TH} text-right`}>{t("Runs")}</th><th className={`${TH} text-right`}>{t("Failed")}</th><th className={`${TH} text-right`}>{t("Median duration")}</th>
              <th className={`${TH} text-right`}>{t("Review latency")}</th><th className={`${TH} text-right`}>{t("Tokens")}</th>
            </tr>
          </thead>
          <tbody>
            {panel.table.map((row) => {
              const took = minutes(row.medianDurationMs);
              return (
                <tr key={row.key} data-testid="insight-agent-row">
                  <td className={TD}>
                    <span className="inline-flex items-center gap-2 align-middle">
                      {row.personal
                        ? <span className="grid size-5 place-items-center rounded-full bg-surface text-muted shadow-[inset_0_0_0_1px_var(--color-border)]"><User size={12} aria-hidden /></span>
                        : <AgentFace size={20} />}
                      {row.personal ? t("Personal agents") : row.name}
                    </span>
                  </td>
                  <td className={TD}>
                    {row.personal ? <span className="text-muted">{row.people === 1 ? t("1 person") : t("{count} people", { count: row.people })}</span>
                      : row.managerName ? <span className="inline-flex items-center gap-2 align-middle"><AssigneeAvatar displayName={row.managerName} avatar={row.managerAvatar} size={20} />{row.managerId === currentUserId ? t("You") : row.managerName}</span>
                      : <span className="text-faint">{t("No manager")}</span>}
                  </td>
                  <td className={`${TD} text-muted`}>{row.harnesses.map((id) => t(HARNESS_LABEL[id] ?? id)).join(", ")}</td>
                  <td className={NUM}>{row.runs}</td>
                  <td className={NUM}>{row.failed}</td>
                  <td className={NUM}>{took === null ? "—" : t("{count} min", { count: took })}</td>
                  <td className={NUM}>{row.reviewLatencyHours === null ? "—" : t("{count} h", { count: row.reviewLatencyHours.toFixed(1) })}</td>
                  <td className={NUM}>{`${compact(row.totalTokens)}${compactUnit(row.totalTokens)}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="max-w-[65ch] text-small leading-relaxed text-faint">
        {t("Personal agents are counted together; only each person sees their own runs. Automations are not listed. Tokens are what each harness reports. Runs on desktop runners that are offline are counted when they reconnect.")}
      </p>
    </div>
  );
}
