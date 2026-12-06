"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import { useT } from "@/components/i18n-context";
import {
  VIEW_GROUPINGS,
  VIEW_ORDERINGS,
  type TaskViewDisplay,
  type ViewGrouping,
  type ViewOrdering,
  type ViewProperty,
} from "@/lib/task-view";
import type { TaskViewSummary } from "@/lib/task-views";

const GROUPING_LABEL: Record<ViewGrouping, string> = {
  status: "Status",
  assignee: "Assignee",
  project: "Project",
  priority: "Priority",
  label: "Label",
  dueDate: "Due date",
};

const ORDERING_LABEL: Record<ViewOrdering, string> = {
  manual: "Manual",
  status: "Status",
  priority: "Priority",
  created: "Created",
  updated: "Last updated",
  dueDate: "Due date",
};

/** The Columns chips, in the order of design-final p02/05. ID and status are always drawn. */
const COLUMNS: { property: ViewProperty; label: string }[] = [
  { property: "run", label: "Run" },
  { property: "priority", label: "Priority" },
  { property: "assignee", label: "Assignee" },
  { property: "dates", label: "Updated" },
  { property: "labels", label: "Labels" },
  { property: "dueDate", label: "Due" },
  { property: "estimate", label: "Estimate" },
  { property: "project", label: "Project" },
];

const SELECT = "h-[30px] w-[178px] appearance-none rounded-lg border border-border bg-bg px-2.5 pr-8 text-body text-text";

function Toggle({ on, onChange, label, data }: { on: boolean; onChange: (next: boolean) => void; label: string; data: string }) {
  return (
    <label className="flex h-[30px] cursor-pointer items-center justify-between gap-3 text-body text-text">
      {label}
      <input type="checkbox" role="switch" {...{ [data]: "" }} checked={on} onChange={(event) => onChange(event.target.checked)} className="peer sr-only" />
      <span aria-hidden className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-accent ${on ? "bg-text" : "bg-border-strong"}`}>
        <span className={`absolute top-[2px] size-[14px] rounded-full bg-bg shadow-[0_1px_2px_rgba(0,0,0,.2)] transition-[left] ${on ? "left-[14px]" : "left-[2px]"}`} />
      </span>
    </label>
  );
}

/**
 * Display options for the current list (design-final p02/05): Group by, Order by, closed and empty
 * groups, Columns, then Reset and Save view. Opened by the toolbar button or Shift V.
 */
export function DisplayOptions({
  display,
  hideProject = false,
  onChange,
  activeView,
  onSaveForEveryone,
  onSavePersonal,
  onResetPersonal,
  saving,
  error,
}: {
  display: TaskViewDisplay;
  hideProject?: boolean;
  onChange: (next: TaskViewDisplay) => void;
  activeView: TaskViewSummary | null;
  onSaveForEveryone: () => Promise<void>;
  onSavePersonal: () => Promise<void>;
  /** Back to the view's own display, or the defaults when no view is open. */
  onResetPersonal: () => Promise<void>;
  saving: boolean;
  error: string | null;
}) {
  const t = useT();
  const toggleProperty = (property: ViewProperty) =>
    onChange({
      ...display,
      properties: display.properties.includes(property)
        ? display.properties.filter((value) => value !== property)
        : [...display.properties, property],
    });
  const save = activeView ? (activeView.canManage ? onSaveForEveryone : onSavePersonal) : null;
  return (
    <div data-task-display className="-m-1 text-body">
      <div className="space-y-2.5 border-b border-border p-3">
        <label className="flex items-center justify-between gap-3">
          <span className="text-small text-muted">{t("Group by")}</span>
          <span className="relative shrink-0"><select data-display-grouping value={display.grouping} onChange={(event) => onChange({ ...display, grouping: event.target.value as ViewGrouping })} className={SELECT}>
            {VIEW_GROUPINGS.map((value) => <option key={value} value={value}>{t(GROUPING_LABEL[value])}</option>)}
          </select><ChevronsUpDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-faint" aria-hidden /></span>
        </label>
        <label className="flex items-center justify-between gap-3">
          <span className="text-small text-muted">{t("Order by")}</span>
          <span className="relative shrink-0"><select data-display-ordering value={display.ordering} onChange={(event) => onChange({ ...display, ordering: event.target.value as ViewOrdering })} className={SELECT}>
            {VIEW_ORDERINGS.map((value) => <option key={value} value={value}>{t(ORDERING_LABEL[value])}</option>)}
          </select><ChevronsUpDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-faint" aria-hidden /></span>
        </label>
      </div>
      <div className="border-b border-border px-3 py-2">
        <Toggle data="data-display-closed" label={t("Show closed tasks")} on={display.showClosed} onChange={(showClosed) => onChange({ ...display, showClosed })} />
        <Toggle data="data-display-empty" label={t("Show empty groups")} on={display.showEmptyGroups} onChange={(showEmptyGroups) => onChange({ ...display, showEmptyGroups })} />
        <Toggle data="data-display-subissues" label={t("Show sub-issues")} on={display.subIssues} onChange={(subIssues) => onChange({ ...display, subIssues })} />
      </div>
      <div className="border-b border-border p-3">
        <div className="pb-2 text-small text-muted">{t("Columns")}</div>
        <div className="flex flex-wrap gap-1.5">
          {COLUMNS.filter(({ property }) => !hideProject || property !== "project").map(({ property, label }) => {
            const on = display.properties.includes(property);
            return (
              <button key={property} type="button" data-display-property={property} aria-pressed={on} onClick={() => toggleProperty(property)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-small transition-colors [&>svg]:size-3.5 ${on ? "border-transparent bg-elevated text-text" : "border-border bg-bg text-text hover:bg-elevated"}`}>
                {on && <Check aria-hidden />}{t(label)}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex items-center justify-end gap-1.5 p-3">
        {error && <p role="alert" className="mr-auto text-small text-danger">{t(error)}</p>}
        <button type="button" data-display-reset disabled={saving} onClick={() => void onResetPersonal()} className="h-[30px] rounded-lg px-2.5 text-small text-muted hover:bg-elevated hover:text-text disabled:opacity-40">{t("Reset")}</button>
        <button type="button" data-display-save disabled={saving || !save} title={save ? undefined : t("Open a saved view to save its display")} onClick={() => save && void save()}
          className="inline-flex h-[30px] items-center rounded-lg border border-border-strong bg-bg px-3 text-small font-medium text-text hover:bg-active disabled:opacity-40">{t("Save view")}</button>
      </div>
    </div>
  );
}
