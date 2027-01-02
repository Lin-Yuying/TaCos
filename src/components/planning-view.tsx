"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams, useRouter } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Download, Plus, Settings, X } from "lucide-react";
import { PriorityIcon, ProjectIcon, StatusIcon } from "@/components/icons";
import { AssigneeAvatar } from "@/components/issue-table";
import { Menu, MenuItem } from "@/components/menu";
import { Modal } from "@/components/ui/modal";
import { ICON_BTN, PageHead, PRIMARY_BTN, type PageTab } from "@/components/ui/page-head";
import { useT, useLocale } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import { useDetailSource } from "@/components/detail-navigation";
import { issueRef } from "@/lib/format";
import { CYCLE_STATUSES, CYCLE_STATUS_META, STATUS_META, STATUS_ORDER, type Status } from "@/lib/constants";
import type { Label, IssueWithLabels } from "@/lib/issues";
import type { CycleDetail, CycleSettings, CycleSummary } from "@/lib/planning/cycles";
import type { Initiative, RoadmapBar } from "@/lib/planning/initiatives";
import { completeCycleAction, planIssuesAction, saveCycleSettingsAction } from "@/app/planning-actions";
import { eachDay, formatDay, formatDayRange } from "@/lib/planning/dates";
import { primaryButton, quietButton } from "@/components/planning-ui";
import { PlanningRoadmap } from "@/components/planning-roadmap";
import { PlanningInitiatives } from "@/components/planning-initiatives";

const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
const SMALL_ICON = "grid size-7 place-items-center rounded-md text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";

export type PlanningTab = "cycles" | "roadmap" | "initiatives";

const TABS: Array<{ key: PlanningTab; label: string }> = [
  { key: "cycles", label: "Cycles" },
  { key: "roadmap", label: "Roadmap" },
  { key: "initiatives", label: "Initiatives" },
];

type MemberOption = { id: string; displayName: string; avatar: string | null };
type ProjectOption = { id: string; name: string; key: string; color: string; icon: string | null };
type CandidateTask = IssueWithLabels;

export function PlanningView({
  workspaceId,
  tab,
  isAdmin,
  currentUserId,
  settings,
  cycles,
  selectedCycle,
  selectedCycleId,
  candidates,
  initiatives,
  roadmap,
  members,
  projects,
  labels,
}: {
  workspaceId: string;
  tab: PlanningTab;
  isAdmin: boolean;
  currentUserId: string;
  settings: CycleSettings;
  cycles: CycleSummary[];
  selectedCycle: CycleDetail | null;
  selectedCycleId: string;
  candidates: CandidateTask[];
  initiatives: Initiative[];
  roadmap: RoadmapBar[];
  members: MemberOption[];
  projects: ProjectOption[];
  labels: Label[];
}) {
  const t = useT();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  function tabHref(next: PlanningTab): string {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", next);
    params.delete("cycle");
    return `${pathname}?${params.toString()}`;
  }
  const tabs: PageTab[] = TABS.map(({ key, label }) => ({
    label: t(label),
    href: tabHref(key),
    on: tab === key,
  }));
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="planning-page">
      {tab === "cycles" && (
        <CyclesTab
          workspaceId={workspaceId}
          isAdmin={isAdmin}
          currentUserId={currentUserId}
          settings={settings}
          cycles={cycles}
          selected={selectedCycle}
          selectedCycleId={selectedCycleId}
          candidates={candidates}
          tabs={tabs}
        />
      )}
      {tab === "roadmap" && (
        <PlanningRoadmap workspaceId={workspaceId} projects={roadmap} members={members} tabs={tabs} />
      )}
      {tab === "initiatives" && (
        <PlanningInitiatives workspaceId={workspaceId} tabs={tabs} currentUserId={currentUserId} isAdmin={isAdmin}
          initiatives={initiatives} members={members} projects={projects} labels={labels} />
      )}
    </div>
  );
}

function CyclesTab({
  workspaceId,
  isAdmin,
  currentUserId,
  settings,
  cycles,
  selected,
  selectedCycleId,
  candidates,
  tabs,
}: {
  workspaceId: string;
  isAdmin: boolean;
  currentUserId: string;
  settings: CycleSettings;
  cycles: CycleSummary[];
  selected: CycleDetail | null;
  selectedCycleId: string;
  candidates: CandidateTask[];
  tabs: PageTab[];
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { confirm, toast } = useUI();
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useDetailSource("task", selected?.tasks.map((task) => task.id) ?? []);

  function cycleHref(cycleId: string): string {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", "cycles");
    params.set("cycle", cycleId);
    return `${pathname}?${params.toString()}`;
  }

  async function enableCycles() {
    setBusy(true);
    const result = await saveCycleSettingsAction(workspaceId, {
      enabled: true,
      durationWeeks: settings.durationWeeks,
      startDay: settings.startDay,
      cooldownWeeks: settings.cooldownWeeks,
      upcomingCount: settings.upcomingCount,
      autoAdd: settings.autoAdd,
    });
    setBusy(false);
    if (!result.ok) setError(result.error);
    else router.refresh();
  }

  async function completeCycle() {
    if (!selected) return;
    const ok = await confirm(
      t("Complete {cycle}?", { cycle: selected.cycle.name }),
      {
        body: t("{count} unfinished tasks will move to the next cycle. Done and canceled tasks stay in {cycle}.", {
          count: selected.cycle.progress.open,
          cycle: selected.cycle.name,
        }),
        action: t("Complete cycle"),
        tone: "primary",
      }
    );
    if (!ok) return;
    setBusy(true);
    const result = await completeCycleAction(workspaceId, selected.cycle.id);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast(t("Moved {count} unfinished tasks to the next cycle.", { count: result.data.moved }));
    router.refresh();
  }

  // design-final p12/04: cycles off (or none yet) is an empty page with Cycle settings and Turn on cycles.
  if (cycles.length === 0) {
    return (
      <>
        <PageHead title={t("Planning")} tabs={tabs} />
        <div className="mx-auto mt-[154px] flex max-w-[420px] flex-col items-center px-6 text-center" data-testid="planning-empty-cycles">
          <h2 className="text-lead font-semibold text-text">{t("Plan work in cycles")}</h2>
          <p className="mt-2 text-body text-muted">
            {t("A cycle is a fixed run of one or two weeks. Unfinished tasks move to the next one, and the burndown shows whether you will make it.")}
          </p>
          <span className="mt-4 flex items-center gap-2">
            <Link href={`/${workspaceId}/settings#cycles`} className={GHOST_BTN} data-testid="cycle-settings-link">{t("Cycle settings")}</Link>
            {isAdmin && (
              <button type="button" onClick={enableCycles} disabled={busy} className={PRIMARY_BTN} data-testid="cycles-enable">
                {t("Turn on cycles")}
              </button>
            )}
          </span>
          {!isAdmin && <p className="mt-3 text-small text-faint">{t("Ask a workspace admin to turn on cycles in Settings.")}</p>}
          {error && <div className="mt-3 text-small text-danger">{error}</div>}
        </div>
      </>
    );
  }

  // Oldest first, so the arrows step through time.
  const ordered = [...cycles].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const at = ordered.findIndex((cycle) => cycle.id === selectedCycleId);
  const current = ordered[at];
  const prev = at > 0 ? ordered[at - 1] : null;
  const next = at >= 0 && at < ordered.length - 1 ? ordered[at + 1] : null;
  const grouped = CYCLE_STATUSES.map((status) => ({
    status,
    rows: cycles.filter((cycle) => cycle.status === status),
  })).filter((group) => group.rows.length > 0);

  const picker = (
    <span className="flex items-center gap-1" data-testid="cycle-nav">
      {prev ? (
        <Link href={cycleHref(prev.id)} scroll={false} aria-label={t("Previous cycle")} className={SMALL_ICON}><ChevronLeft aria-hidden /></Link>
      ) : <span className={`${SMALL_ICON} opacity-30`} aria-hidden><ChevronLeft /></span>}
      <Menu width={300} align="right" ariaLabel={t("Pick a cycle")}
        triggerClassName="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-small tabular-nums text-muted transition-colors hover:bg-active hover:text-text"
        trigger={<>{current ? `${formatCycleName(current.name, t)} · ${formatDayRange(current.startsAt, current.endsAt, locale)}` : t("Pick a cycle")}<ChevronDown size={12} className="text-faint" aria-hidden /></>}>
        {(close) => (
          <div data-testid="cycle-list">
            {grouped.map((group) => (
              <section key={group.status}>
                <div className="px-2 pb-0.5 pt-1.5 text-caption text-faint">{t(CYCLE_STATUS_META[group.status].label)}</div>
                {group.rows.map((cycle) => (
                  <Link key={cycle.id} href={cycleHref(cycle.id)} scroll={false} onClick={close}
                    data-testid={`cycle-row-${cycle.number}`} aria-current={cycle.id === selectedCycleId ? "true" : undefined}
                    className={`flex items-baseline gap-2 rounded-md px-2 py-1.5 text-small transition-colors hover:bg-active ${cycle.id === selectedCycleId ? "bg-active" : ""}`}>
                    <span className="truncate tabular-nums text-text">{formatCycleName(cycle.name, t)}</span>
                    <span className="truncate text-caption tabular-nums text-faint">{formatDayRange(cycle.startsAt, cycle.endsAt, locale)}</span>
                    <span className="ml-auto shrink-0 text-caption tabular-nums text-faint">{cycle.progress.done}/{cycle.progress.total - cycle.progress.canceled}</span>
                  </Link>
                ))}
              </section>
            ))}
          </div>
        )}
      </Menu>
      {next ? (
        <Link href={cycleHref(next.id)} scroll={false} aria-label={t("Next cycle")} className={SMALL_ICON}><ChevronRight aria-hidden /></Link>
      ) : <span className={`${SMALL_ICON} opacity-30`} aria-hidden><ChevronRight /></span>}
    </span>
  );

  const actions = selected && (
    <span className="flex items-center gap-1">
      <button type="button" onClick={() => setAddOpen(true)} className={GHOST_BTN} data-testid="cycle-add-tasks"><Plus aria-hidden />{t("Add tasks")}</button>
      <Menu width={220} align="right" ariaLabel={t("Cycle options")} triggerClassName={ICON_BTN} trigger={<Settings aria-hidden />}>
        {(close) => (
          <>
            <MenuItem onSelect={() => { close(); router.push(`/${workspaceId}/settings#cycles`); }}><Settings size={14} aria-hidden />{t("Cycle settings")}</MenuItem>
            <MenuItem onSelect={() => { close(); const link = document.createElement("a"); link.href = `/api/cycles/${selected.cycle.id}/calendar`; link.download = ""; link.click(); }}><Download size={14} aria-hidden />{t("Download as calendar file")}</MenuItem>
            {isAdmin && selected.cycle.status !== "completed" && (
              <MenuItem onSelect={() => { close(); void completeCycle(); }}><CircleCheck size={14} aria-hidden />{t("Complete cycle")}</MenuItem>
            )}
          </>
        )}
      </Menu>
    </span>
  );

  return (
    <>
      <PageHead title={t("Planning")} tabs={tabs} actions={actions} tabsRight={picker} />
      {error && <div className="border-b border-border px-5 py-2 text-small text-danger" role="alert">{error}</div>}
      {selected ? (
        <CycleDetailPanel
          workspaceId={workspaceId}
          currentUserId={currentUserId}
          detail={selected}
          candidates={candidates}
          addOpen={addOpen}
          onAddOpen={setAddOpen}
          onError={setError}
          onToast={toast}
        />
      ) : (
        <p className="px-5 py-6 text-body text-faint">{t("Pick a cycle to see its tasks.")}</p>
      )}
    </>
  );
}

function formatCycleName(name: string, t: ReturnType<typeof useT>): string {
  return /^Cycle (\d+)$/.test(name) ? t("Cycle {n}", { n: name.slice(6) }) : name;
}

const TASK_GROUPS: Status[] = STATUS_ORDER;

function CycleDetailPanel({
  workspaceId,
  currentUserId,
  detail,
  candidates,
  addOpen,
  onAddOpen,
  onError,
  onToast,
}: {
  workspaceId: string;
  currentUserId: string;
  detail: CycleDetail;
  candidates: CandidateTask[];
  addOpen: boolean;
  onAddOpen: (open: boolean) => void;
  onError: (message: string | null) => void;
  onToast: (message: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { openIssue } = useUI();
  const [removing, setRemoving] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const cycle = detail.cycle;
  const candidatesShown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return candidates;
    return candidates.filter(
      (task) =>
        task.title.toLowerCase().includes(needle) ||
        issueRef(task).toLowerCase().includes(needle) ||
        task.projectName.toLowerCase().includes(needle)
    );
  }, [candidates, query]);

  async function removeTask(issueId: string) {
    setRemoving(issueId);
    const result = await planIssuesAction(workspaceId, null, [issueId]);
    setRemoving(null);
    if (!result.ok) {
      onError(result.error);
      return;
    }
    onError(null);
    router.refresh();
  }

  async function addTasks() {
    if (picked.size === 0) return;
    setSaving(true);
    const result = await planIssuesAction(workspaceId, cycle.id, [...picked]);
    setSaving(false);
    if (!result.ok) {
      onError(result.error);
      return;
    }
    onToast(t("Added {count} tasks to {cycle}.", { count: result.data.moved, cycle: formatCycleName(cycle.name, t) }));
    setPicked(new Set());
    setQuery("");
    onAddOpen(false);
    router.refresh();
  }

  const committed = cycle.progress.total - cycle.progress.canceled;
  const days = eachDay(cycle.startsAt, cycle.endsAt).length;
  const today = new Date().toISOString().slice(0, 10);
  const dayOf = Math.min(days, Math.max(0, eachDay(cycle.startsAt, today < cycle.endsAt ? today : cycle.endsAt).length));
  // Groups by status in the Tasks order.
  // Within a status, by reference: CORE-1, CORE-2, FIELD-4 (design-final p12/01).
  const byRef = (a: (typeof detail.tasks)[number], b: (typeof detail.tasks)[number]) => issueRef(a).localeCompare(issueRef(b), undefined, { numeric: true });
  const groups = TASK_GROUPS.map((status) => ({ status, rows: detail.tasks.filter((task) => task.status === status).sort(byRef) }))
    .filter((group) => group.rows.length > 0);
  const members = [...detail.members].sort((a, b) => Number(b.id === currentUserId) - Number(a.id === currentUserId));

  return (
    <div className="flex min-h-0 flex-1 max-[760px]:flex-col" data-testid={`cycle-detail-${cycle.number}`}>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-8 pt-4" data-testid="cycle-tasks">
        {detail.tasks.length === 0 ? (
          <p className="px-1 py-6 text-body text-faint" data-testid="cycle-tasks-empty">
            {t("No tasks in this cycle yet. Add active tasks the team will finish in this period.")}
          </p>
        ) : groups.map(({ status, rows }) => (
          <section key={status} className="mb-3 max-w-[1160px]">
            <h2 className="flex h-[34px] items-center gap-2 px-1 text-small font-semibold text-muted">
              <StatusIcon status={status} size={13} />{t(STATUS_META[status].label)}
              <span className="text-meta font-normal tabular-nums text-faint">{rows.length}</span>
            </h2>
            {rows.map((task) => (
              <div key={task.id} className="group/row -mx-1 flex h-10 items-center rounded-lg px-2 hover:bg-active">
                <button type="button" onClick={() => openIssue(task.id)} data-testid="cycle-task-row"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <StatusIcon status={task.status} size={14} />
                  <span className="w-[72px] shrink-0 whitespace-nowrap font-mono text-meta tabular-nums tracking-[0.02em] text-faint">{issueRef(task)}</span>
                  <span className={`min-w-0 flex-1 truncate text-body ${task.status === "done" ? "text-muted" : "text-text"}`}>{task.title}</span>
                  <span className="flex w-4 shrink-0 justify-center">{task.priority > 0 ? <PriorityIcon priority={task.priority} size={14} /> : null}</span>
                  <span className="flex w-[44px] shrink-0 justify-end -space-x-1">
                    {task.assignees.slice(0, 2).map((assignee) => (
                      <AssigneeAvatar key={assignee.id} displayName={assignee.displayName} avatar={assignee.avatar} size={22} />
                    ))}
                  </span>
                </button>
                <button type="button" aria-label={t("Remove {task} from this cycle", { task: issueRef(task) })} title={t("Remove from cycle")}
                  disabled={removing === task.id} onClick={() => removeTask(task.id)}
                  className="ml-1 grid size-6 shrink-0 place-items-center rounded text-faint opacity-0 transition-opacity hover:bg-bg hover:text-text focus-visible:opacity-100 group-hover/row:opacity-100">
                  <X size={13} />
                </button>
              </div>
            ))}
          </section>
        ))}
      </div>

      <aside className="w-[340px] shrink-0 overflow-y-auto border-l border-border-soft px-5 pb-8 pt-[18px] max-[760px]:w-full max-[760px]:border-l-0 max-[760px]:border-t" data-testid="cycle-side">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-title font-semibold text-text">{formatCycleName(cycle.name, t)}</h2>
          {cycle.status === "active" && <span className="text-meta tabular-nums text-faint">{t("Day {day} of {days}", { day: dayOf, days })}</span>}
        </div>
        <div className="mt-4 grid grid-cols-3 overflow-hidden rounded-[10px] border border-border-soft" data-testid="cycle-progress">
          {[[committed, t("Committed")], [cycle.progress.done, t("Done")], [cycle.progress.open, t("Remaining")]].map(([value, label], index) => (
            <div key={String(label)} className={`px-3.5 py-2.5 ${index > 0 ? "border-l border-border-soft" : ""}`}>
              <div className="text-heading font-semibold tabular-nums text-text">{value}</div>
              <div className="mt-0.5 text-meta text-muted">{label}</div>
            </div>
          ))}
        </div>
        <section className="mt-6" data-testid="cycle-burndown">
          <h3 className="text-meta font-medium text-faint">{t("Burndown")}</h3>
          <BurndownChart points={detail.burndown} startsAt={cycle.startsAt} endsAt={cycle.endsAt} total={committed} />
          <div className="mt-2 flex justify-between text-meta tabular-nums text-muted">
            <span>{formatDay(cycle.startsAt, locale)}</span><span>{formatDay(cycle.endsAt, locale)}</span>
          </div>
        </section>
        <section className="mt-6" data-testid="cycle-capacity">
          <h3 className="text-meta font-medium text-faint">{t("Capacity")}</h3>
          {members.length === 0 ? (
            <p className="mt-2 text-small text-faint">{t("No one has tasks in this cycle yet.")}</p>
          ) : (
            <div className="mt-1.5">
              {members.map((member) => {
                const over = member.usual !== null && member.count > member.usual;
                return (
                  <div key={member.id} className="flex h-[29px] items-center gap-2" data-testid="cycle-member">
                    <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={20} />
                    <span className="min-w-0 flex-1 truncate text-body text-text">{member.id === currentUserId ? t("You") : member.displayName}</span>
                    <span className={`shrink-0 text-small tabular-nums ${over ? "text-[#f2994a]" : "text-muted"}`}
                      title={member.usual === null ? t("Needs one completed cycle") : t("Finished {count} per cycle over the last completed cycles", { count: member.usual })}>
                      {member.usual === null ? member.count : t("{count} of {usual}", { count: member.count, usual: member.usual })}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </aside>

      <Modal open={addOpen} onClose={() => onAddOpen(false)} title={t("Add tasks to {cycle}", { cycle: cycle.name })} className="max-w-[480px] !p-0">
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h2 className="text-lead font-semibold">{t("Add tasks to {cycle}", { cycle: cycle.name })}</h2>
          <button type="button" onClick={() => onAddOpen(false)} aria-label={t("Close")} className="rounded p-1 text-faint transition-colors hover:bg-elevated hover:text-text">
            <X size={14} />
          </button>
        </div>
        <div className="space-y-3 p-4">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Search tasks")} aria-label={t("Search tasks")}
            className="h-[34px] w-full rounded-lg border border-border-strong bg-bg px-2.5 text-body" data-testid="cycle-add-search" />
          <div className="max-h-[46vh] space-y-0.5 overflow-y-auto rounded-lg border border-border-soft p-1" data-testid="cycle-candidates">
            {candidatesShown.length === 0 ? (
              <p className="px-3 py-4 text-small text-faint">{t("Every active task is already in a cycle.")}</p>
            ) : (
              candidatesShown.map((task) => {
                const checked = picked.has(task.id);
                return (
                  <label key={task.id} data-testid="cycle-candidate" className="flex cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-2 hover:bg-surface">
                    <input type="checkbox" checked={checked} onChange={() => {
                      setPicked((prev) => {
                        const nextSet = new Set(prev);
                        if (checked) nextSet.delete(task.id);
                        else nextSet.add(task.id);
                        return nextSet;
                      });
                    }} />
                    <span className="min-w-0 flex-1 truncate text-body">{task.title}</span>
                    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-meta tabular-nums text-faint">
                      <ProjectIcon color={task.projectColor} icon={task.projectIcon} size={12} />
                      {issueRef(task)}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
          <button type="button" onClick={() => onAddOpen(false)} className={quietButton}>{t("Cancel")}</button>
          <button type="button" onClick={addTasks} disabled={saving || picked.size === 0} className={`${primaryButton} tabular-nums`} data-testid="cycle-add-submit">
            {t("Add {count} tasks", { count: picked.size })}
          </button>
        </div>
      </Modal>
    </div>
  );
}

/** design-final p12/01: remaining tasks as a line, the even pace from the committed count to zero dashed. */
function BurndownChart({ points, startsAt, endsAt, total }: { points: CycleDetail["burndown"]; startsAt: string; endsAt: string; total: number }) {
  const t = useT();
  const days = eachDay(startsAt, endsAt);
  const W = 300, H = 130, PAD = 6;
  const span = Math.max(1, days.length - 1);
  const max = Math.max(1, total, ...points.map((point) => point.remaining));
  const x = (day: string) => PAD + (Math.max(0, days.indexOf(day)) / span) * (W - PAD * 2);
  const y = (value: number) => PAD + (1 - value / max) * (H - PAD * 2);
  const line = points.map((point) => `${x(point.day).toFixed(1)},${y(point.remaining).toFixed(1)}`).join(" ");
  const last = points.at(-1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 block h-[130px] w-full" role="img"
      aria-label={last ? t("Remaining tasks per day: {remaining} now, {total} at the start", { remaining: last.remaining, total: points[0].remaining }) : t("The burndown starts when the cycle starts.")}>
      <line x1={PAD} y1={PAD} x2={W - PAD} y2={PAD} className="stroke-border-soft" strokeWidth="1" />
      <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} className="stroke-border" strokeWidth="1" />
      <line x1={PAD} y1={y(total)} x2={W - PAD} y2={y(0)} className="stroke-faint" strokeWidth="1" strokeDasharray="3 3" />
      {points.length > 1 && <polyline points={line} fill="none" className="stroke-text" strokeWidth="1.6" strokeLinejoin="round" />}
      {last && <circle cx={x(last.day)} cy={y(last.remaining)} r="2.2" className="fill-text" />}
    </svg>
  );
}
