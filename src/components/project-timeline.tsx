"use client";

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Diamond, Flag, Plus, Trash2, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { useT, useLocale } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import { useDetailSource } from "@/components/detail-navigation";
import { issueRef } from "@/lib/format";
import type { IssueWithLabels } from "@/lib/issues";
import type { Milestone } from "@/lib/planning/milestones";
import { addDays, daysBetween, todayDay } from "@/lib/planning/dates";
import { FieldLabel, inputClass, primaryButton, quietButton } from "@/components/planning-ui";
import { createMilestoneAction, deleteMilestoneAction, updateMilestoneAction } from "@/app/planning-actions";

type Draft = {
  id: string | null;
  name: string;
  description: string;
  targetDate: string;
};

type Scale = "weeks" | "months" | "quarters";
const SCALES: [Scale, string][] = [["weeks", "Weeks"], ["months", "Months"], ["quarters", "Quarters"]];
/** How many columns fill the grid before it scrolls sideways. */
const VISIBLE: Record<Scale, number> = { weeks: 8, months: 4, quarters: 4 };
const HEADER_H = 52;
const ROW = 40;

function estimateLabelPx(label: string): number {
  let em = 0;
  for (const ch of label) em += ch.charCodeAt(0) > 255 ? 1 : 0.6;
  return em * 12;
}

/** The first day of the column that holds `day`. */
function unitStart(day: string, scale: Scale): string {
  const [y, m] = day.split("-").map(Number);
  if (scale === "months") return `${y}-${String(m).padStart(2, "0")}-01`;
  if (scale === "quarters") return `${y}-${String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  return addDays(day, -weekday);
}
function nextUnit(start: string, scale: Scale): string {
  if (scale === "weeks") return addDays(start, 7);
  const [y, m] = start.split("-").map(Number);
  const months = scale === "months" ? 1 : 3;
  const next = new Date(Date.UTC(y, m - 1 + months, 1));
  return next.toISOString().slice(0, 10);
}
function unitLabel(start: string, scale: Scale, locale: "en" | "zh") {
  const date = new Date(`${start}T00:00:00Z`);
  const tag = locale === "zh" ? "zh-CN" : "en-US";
  if (scale === "months") return date.toLocaleDateString(tag, { month: "long", timeZone: "UTC" });
  if (scale === "weeks") return date.toLocaleDateString(tag, { month: "short", day: "numeric", timeZone: "UTC" });
  return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
}

type Bar = { from: string; to: string; tone: "done" | "progress" | "todo"; label: string; undated?: boolean };
type Line = { kind: "milestone"; milestone: Milestone | null; name: string } | { kind: "task"; task: IssueWithLabels; bar: Bar | null };

/**
 * design-final p07/02, project Timeline: milestones and their tasks down the left, a column per
 * week, month or quarter on the right. A milestone is a diamond on its target date (filled once
 * all its tasks are done); a task is a bar from the day it was created to its due date, coloured
 * by status. Today is the orange line. Clicking a milestone edits it; clicking a task opens it.
 */
export function ProjectTimeline({
  workspaceId,
  projectId,
  milestones,
  issues,
  headSlot,
}: {
  workspaceId: string;
  projectId: string;
  milestones: Milestone[];
  issues: IssueWithLabels[];
  /** The project's tabs row, where Weeks / Months / Quarters goes. */
  headSlot: HTMLElement | null;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { openIssue, confirm } = useUI();
  useDetailSource("task", issues.map((issue) => issue.id));
  const [scale, setScale] = useState<Scale>("months");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const today = todayDay();

  const lines = useMemo(() => {
    const barOf = (task: IssueWithLabels): Bar | null => {
      const from = task.createdAt.slice(0, 10);
      const done = task.status === "done" || task.status === "canceled";
      const to = task.dueDate ?? (done ? task.updatedAt.slice(0, 10) : null);
      const review = task.reviewStatus === "pending" || task.delegationStatus === "review";
      const lead = task.assignees[0]?.displayName.split(" ")[0];
      const tone = done ? "done" : task.status === "in_progress" || review ? "progress" : "todo";
      const label = done ? t("Done") : review ? t("Needs review")
        : task.status === "in_progress" ? (lead ? `${t("In progress")} · ${lead}` : t("In progress")) : t("Todo");
      if (!to) {
        // Show undated open tasks as a soft open-ended marker so the timeline row isn't mysteriously blank.
        return { from, to: from < today ? today : from, tone, label: `${label} · ${t("No due date")}`, undated: true };
      }
      return { from: to < from ? to : from, to, tone, label };
    };
    // Within a milestone, in the order the bars start (then by number).
    const ordered = (tasks: IssueWithLabels[]) => tasks.map((task) => ({ task, bar: barOf(task) }))
      .sort((a, b) => (a.bar?.from ?? "9999").localeCompare(b.bar?.from ?? "9999") || a.task.number - b.task.number);
    const out: Line[] = [];
    for (const milestone of milestones) {
      out.push({ kind: "milestone", milestone, name: milestone.name });
      for (const line of ordered(issues.filter((issue) => issue.milestoneId === milestone.id))) out.push({ kind: "task", ...line });
    }
    const loose = issues.filter((issue) => !issue.milestoneId && (issue.dueDate || !milestones.length));
    if (loose.length) {
      if (milestones.length) out.push({ kind: "milestone", milestone: null, name: t("No milestone") });
      for (const line of ordered(loose)) out.push({ kind: "task", ...line });
    }
    return out;
  }, [issues, milestones, t, today]);

  // Columns start one before today's and run until the last date shown, at least a screen's worth.
  const units = useMemo(() => {
    const first = unitStart(addDays(unitStart(today, scale), -1), scale);
    const last = [today, ...lines.flatMap((line) => line.kind === "task" ? (line.bar ? [line.bar.to] : []) : line.milestone?.targetDate ? [line.milestone.targetDate] : [])].sort().at(-1)!;
    const list = [first];
    while (list.length < VISIBLE[scale] || nextUnit(list.at(-1)!, scale) <= last) {
      list.push(nextUnit(list.at(-1)!, scale));
      if (list.length > 120) break;
    }
    return list;
  }, [lines, scale, today]);
  const end = nextUnit(units.at(-1)!, scale);
  /** Where a day falls, in columns from the left edge (2.5 is half-way through the third). */
  const at = (day: string) => {
    if (day <= units[0]) return 0;
    if (day >= end) return units.length;
    let index = units.findIndex((start, i) => day < (units[i + 1] ?? end)) ;
    if (index < 0) index = units.length - 1;
    const start = units[index], next = units[index + 1] ?? end;
    return index + daysBetween(start, day) / daysBetween(start, next);
  };
  const pct = (columns: number) => `${(columns / units.length) * 100}%`;
  const width = `${(units.length / VISIBLE[scale]) * 100}%`;

  function openCreate() {
    setDraft({ id: null, name: "", description: "", targetDate: "" });
    setError(null);
  }

  function openEdit(milestone: Milestone) {
    setDraft({ id: milestone.id, name: milestone.name, description: milestone.description, targetDate: milestone.targetDate ?? "" });
    setError(null);
  }

  async function save() {
    if (!draft) return;
    if (!draft.name.trim()) {
      setError(t("Name is required"));
      return;
    }
    setSaving(true);
    const input = { name: draft.name, description: draft.description, targetDate: draft.targetDate || null };
    const result = draft.id
      ? await updateMilestoneAction(workspaceId, projectId, draft.id, input)
      : await createMilestoneAction(workspaceId, projectId, input);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDraft(null);
    router.refresh();
  }

  async function remove() {
    if (!draft?.id) return;
    const ok = await confirm(t("Delete this milestone?"), { body: t("Its tasks stay in the project and lose the milestone."), action: t("Delete") });
    if (!ok) return;
    setSaving(true);
    const result = await deleteMilestoneAction(workspaceId, projectId, draft.id);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDraft(null);
    router.refresh();
  }

  const todayAt = at(today);
  const rowName = "flex h-10 items-center gap-2 overflow-hidden whitespace-nowrap px-5 text-body";
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="project-timeline">
      {headSlot && createPortal(
        <div role="radiogroup" aria-label={t("Timeline scale")} className="inline-flex gap-px rounded-lg bg-elevated p-0.5">
          {SCALES.map(([value, label]) => (
            <button key={value} type="button" role="radio" aria-checked={scale === value} onClick={() => setScale(value)}
              className={`inline-flex h-[26px] items-center rounded-md px-2.5 text-small ${scale === value ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted hover:text-text"}`}>
              {t(label)}
            </button>
          ))}
        </div>, headSlot)}
      <div className="grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)] overflow-y-auto max-[600px]:grid-cols-[152px_minmax(0,1fr)]">
        <div className="border-r border-border" data-testid="timeline-names">
          <div className="sticky top-0 z-10 flex h-[52px] items-start border-b border-border bg-bg px-5 pt-1.5 text-small text-faint">{t("Milestones and tasks")}</div>
          {lines.map((line, index) => line.kind === "milestone" ? (
            line.milestone ? (
              <button key={`m${index}`} type="button" data-testid="timeline-milestone" onClick={() => openEdit(line.milestone!)} title={t("Edit {name}", { name: line.name })}
                className={`${rowName} w-full text-left font-medium hover:bg-active`}>
                <Flag size={14} className="shrink-0 text-muted" aria-hidden /><span className="truncate">{line.name}</span>
              </button>
            ) : <div key={`m${index}`} className={`${rowName} font-medium text-muted`}><Flag size={14} className="shrink-0" aria-hidden />{line.name}</div>
          ) : (
            <button key={line.task.id} type="button" data-testid="timeline-task" onClick={() => openIssue(line.task.id)}
              className={`${rowName} w-full text-left hover:bg-active`}>
              <span className="w-[72px] shrink-0 truncate font-mono text-meta tabular-nums text-faint">{issueRef(line.task)}</span>
              <span className="truncate">{line.task.title}</span>
            </button>
          ))}
          <button type="button" onClick={openCreate} data-testid="milestone-new"
            className={`${rowName} w-full text-left text-faint hover:bg-active hover:text-text`}>
            <Plus size={14} aria-hidden />{t("New milestone")}
          </button>
        </div>
        <div className="min-w-0 overflow-x-auto overflow-y-hidden" data-testid="timeline-grid">
          <div className="relative h-full" style={{ width, minHeight: HEADER_H + (lines.length + 1) * ROW }}>
            <div className="sticky top-0 z-10 flex h-[52px] border-b border-border bg-bg">
              {units.map((start, index) => (
                <span key={start} className={`flex min-w-0 flex-1 items-start whitespace-nowrap px-2.5 pt-1.5 text-small tabular-nums text-faint ${index ? "border-l border-border" : ""}`}>
                  <span className="truncate">{unitLabel(start, scale, locale)}</span>
                </span>
              ))}
              {todayAt > 0 && todayAt < units.length && (
                <b
                  aria-hidden
                  className="pointer-events-none absolute bottom-1 z-20 inline-flex h-[18px] -translate-x-1/2 items-center rounded-[4px] bg-bg px-1.5 text-center text-caption font-medium leading-none text-[#f2994a] ring-1 ring-[#f2994a]/35"
                  style={{ left: pct(todayAt) }}
                >
                  {t("Today")}
                </b>
              )}
            </div>
            <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 top-[52px] flex">
              {units.map((start, index) => <i key={start} className={`flex-1 ${index ? "border-l border-surface" : ""}`} />)}
            </div>
            {todayAt > 0 && todayAt < units.length && (
              <div aria-hidden className="pointer-events-none absolute bottom-0 top-[52px] w-px bg-[#f2994a]/70" style={{ left: pct(todayAt) }} />
            )}
            {lines.length === 0 && (
              <p className="relative z-[1] px-6 py-10 text-small text-faint">
                {t("Add milestones or set task due dates to plan this project on the timeline.")}
              </p>
            )}
            {lines.map((line, index) => {
              const top = HEADER_H + index * ROW;
              if (line.kind === "milestone") {
                const day = line.milestone?.targetDate;
                if (!day) return null;
                const done = line.milestone!.progress.total > 0 && line.milestone!.progress.done === line.milestone!.progress.total;
                return <Diamond key={`d${index}`} size={16} aria-label={line.name} data-testid="timeline-diamond"
                  className={`absolute z-[1] -translate-x-1/2 ${done ? "fill-text text-text" : "text-text"}`} style={{ top: top + 12, left: pct(at(day)) }} />;
              }
              if (!line.bar) return null;
              const left = at(line.bar.from), right = Math.max(at(line.bar.to), left + (line.bar.undated ? 0.22 : 0.08));
              const spanCols = right - left;
              const viewportShare = spanCols / VISIBLE[scale];
              const isNarrow = viewportShare < 0.1 || viewportShare * 900 < estimateLabelPx(line.bar.label) + 24;
              const nearRightEdge = right > units.length - 0.55 && left > 0.6;
              const tone = line.bar.undated
                ? "border border-dashed border-border-strong bg-surface/60 text-faint"
                : line.bar.tone === "done" ? "bg-elevated shadow-[inset_3px_0_0_#4cb782] text-muted"
                : line.bar.tone === "progress" ? "bg-elevated shadow-[inset_3px_0_0_#f2c94c] text-text" : "bg-elevated shadow-[inset_3px_0_0_#8a8f98] text-muted";
              return (
                <button key={line.task.id} type="button" data-testid="timeline-bar" onClick={() => openIssue(line.task.id)}
                  title={`${issueRef(line.task)} ${line.task.title}`}
                  className={`absolute z-[1] flex h-6 items-center whitespace-nowrap rounded-md text-meta hover:bg-active ${
                    isNarrow ? "min-w-[10px] overflow-visible" : "overflow-hidden pl-[11px] pr-2"
                  } ${tone}`}
                  style={{ top: top + 8, left: pct(left), width: pct(spanCols) }}>
                  {isNarrow ? (
                    <span className={`absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-meta text-muted ${nearRightEdge ? "right-full mr-1.5" : "left-full ml-1.5"}`}>
                      {line.bar.label}
                    </span>
                  ) : (
                    <span className="truncate">{line.bar.label}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <Modal
        open={draft !== null}
        onClose={() => {
          if (!saving) setDraft(null);
        }}
        title={draft?.id ? t("Edit milestone") : t("New milestone")}
        className="max-w-[420px] !p-0"
      >
        {draft && (
          <div data-testid="milestone-editor">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
              <h2 className="text-lead font-semibold">
                {draft.id ? t("Edit milestone") : t("New milestone")}
              </h2>
              <button
                type="button"
                onClick={() => setDraft(null)}
                aria-label={t("Close")}
                className="text-faint hover:text-text"
              >
                <X size={14} />
              </button>
            </div>
            <div className="space-y-3 p-4">
            {error && <div className="rounded border border-danger/40 p-2 text-small text-danger">{error}</div>}
            <label className="block space-y-1">
              <FieldLabel>{t("Name")}</FieldLabel>
              <input
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                className={inputClass}
                autoFocus
                data-testid="milestone-name"
              />
            </label>
            <label className="block space-y-1">
              <FieldLabel>{t("Description")}</FieldLabel>
              <textarea
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                rows={3}
                className={inputClass}
              />
            </label>
            <label className="block space-y-1">
              <FieldLabel>{t("Target date")}</FieldLabel>
              <input
                type="date"
                value={draft.targetDate}
                onChange={(event) => setDraft({ ...draft, targetDate: event.target.value })}
                className={`${inputClass} tabular-nums`}
                data-testid="milestone-target"
              />
            </label>
            </div>
            {draft.id && (
              <p className="px-4 pb-3 text-small text-faint">
                {t("Its tasks stay in the project and lose the milestone.")}
              </p>
            )}
            <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-2.5">
              {draft.id && (
                <button
                  type="button"
                  onClick={remove}
                  disabled={saving}
                  className="mr-auto flex items-center gap-1 rounded-md px-2 py-1.5 text-small text-faint transition-colors hover:bg-elevated hover:text-danger"
                  data-testid="milestone-delete"
                >
                  <Trash2 size={12} /> {t("Delete")}
                </button>
              )}
              <button type="button" onClick={() => setDraft(null)} className={quietButton} disabled={saving}>
                {t("Cancel")}
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className={primaryButton}
                data-testid="milestone-save"
              >
                {saving ? t("Saving…") : t("Save")}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
