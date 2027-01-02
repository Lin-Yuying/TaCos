"use client";

import type { Dispatch, ReactNode, SetStateAction } from "react";
import { DebouncedInput } from "./ui/debounced-input";
import { TaskFieldManager } from "@/components/task-field-manager";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FloatingPanel } from "@/components/ui/suggestion-menu";
import { ArrowDownUp, ChevronLeft, ChevronRight, Filter, ListFilter, MoreHorizontal, SlidersHorizontal, Plus, Trash2, X } from "lucide-react";
import { PageHead, PRIMARY_BTN, type PageTab } from "@/components/ui/page-head";
import { createPortal } from "react-dom";
import { createTaskFieldAction, deleteTaskFieldAction, taskFieldImpactAction, restoreTaskFieldAction } from "@/app/actions";
import { useUI } from "@/components/ui-context";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import { useT } from "@/components/i18n-context";
import { STATUS_META } from "@/components/icons";
import { PRIORITY_NAMES, STATUS_ORDER } from "@/lib/constants";
import type { IssueWithLabels } from "@/lib/issues";
import {
  BUILTIN_KEYS,
  FIELD_TYPES,
  fieldKey,
  type FieldType,
  type FilterOp,
  type TaskField,
  type TaskView,
  type ViewFilter,
} from "@/lib/task-view";
import { HEADER_INSET, PAGE_INSET } from "@/lib/page-chrome";
import { useDetailVisibleWidth } from "@/components/ui/detail-layout";

const BUILTIN_LABEL: Record<(typeof BUILTIN_KEYS)[number], string> = {
  title: "Title",
  status: "Status",
  priority: "Priority",
  assignee: "Assignee",
  project: "Project",
  dueDate: "Due date",
  source: "Source",
};

const OP_LABEL: Record<FilterOp, string> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  gt: "greater or later than",
  lt: "less or earlier than",
  empty: "is empty",
  not_empty: "is not empty",
};

const TYPE_LABEL: Record<FieldType, string> = {
  text: "Text",
  number: "Number",
  select: "Select",
  date: "Date",
  checkbox: "Checkbox",
};

const inputClass = "h-[28px] min-w-0 rounded-[6px] border border-border bg-bg px-2 text-small text-text focus:border-border-strong focus:outline-none";

/** A fixed list of choices for keys that have one; everything else is typed. */
function choicesFor(
  key: string,
  fields: TaskField[],
  issues: IssueWithLabels[],
  t: (text: string) => string,
  choices?:{projects:string[];members:{id:string;displayName:string}[]}
): { value: string; label: string }[] | null {
  if (key === "status") {
    return [
      { value: "active", label: t("Active") },
      ...STATUS_ORDER.map((value) => ({ value, label: t(STATUS_META[value].label) })),
    ];
  }
  if (key === "source") {
    return [
      { value: "person", label: t("Person") },
      { value: "agent", label: t("Agent") },
    ];
  }
  if (key === "priority") {
    return [1, 2, 3, 4].map((value) => ({ value: String(value), label: t(PRIORITY_NAMES[value as 1]) }));
  }
  if (key === "project") {
    return [...new Set((choices?.projects??issues.map((issue) => issue.projectName)))].map((value) => ({ value, label: value }));
  }
  if (key === "assignee") {
    const people = new Map((choices?.members??issues.flatMap((issue) => issue.assignees)).map((person) => [person.id, person.displayName]));
    return [...people].map(([value, label]) => ({ value, label }));
  }
  const field = fields.find((candidate) => fieldKey(candidate.id) === key);
  if (field?.type === "select") return field.options.map((value) => ({ value, label: value }));
  if (field?.type === "checkbox") return [{ value: "1", label: t("Checked") }];
  return null;
}

function inputType(key: string, fields: TaskField[]): string {
  if (key === "dueDate") return "date";
  const type = fields.find((field) => fieldKey(field.id) === key)?.type;
  return type === "date" ? "date" : type === "number" ? "number" : "text";
}

/** Reads the active filters as words, for the "nothing matches" state. */
export function filterSummary(
  view: TaskView,
  fields: TaskField[],
  issues: IssueWithLabels[],
  t: (text: string) => string,
  choices?:{projects:string[];members:{id:string;displayName:string}[]}
): string {
  return filterLabels(view, fields, issues, t, choices).join("; ");
}

/** One line per filter, "Assignee is Mia Park": the chips over the list and the summary above. */
export function filterLabels(
  view: TaskView,
  fields: TaskField[],
  issues: IssueWithLabels[],
  t: (text: string) => string,
  choices?:{projects:string[];members:{id:string;displayName:string}[]}
): string[] {
  return view.filters
    .map((filter) => {
      const field = fields.find((candidate) => fieldKey(candidate.id) === filter.key);
      const name = field?.name ?? t((BUILTIN_LABEL as Record<string, string>)[filter.key] ?? filter.key);
      if (filter.op === "empty" || filter.op === "not_empty") return `${name} ${t(OP_LABEL[filter.op])}`;
      const value = choicesFor(filter.key, fields, issues, t, choices)?.find((choice) => choice.value === filter.value)?.label ?? filter.value ?? "";
      return `${name} ${t(OP_LABEL[filter.op])} ${value}`;
    });
}

export type TaskToolbarMenu = "actions" | "filter" | "sort" | "display" | null;

type DirectTool = {
  key: "filter" | "sort" | "display";
  label: string;
  icon: typeof Filter;
  width: number;
  panel: ReactNode;
  count: number;
};

// One panel for the three triggers, so closing the old panel cannot cancel a
// new hover. The short close delay bridges the gap from the button to the panel.
function TaskDirectTools({ tools, menu, onMenuChange, compact = false }: {
  tools: readonly DirectTool[];
  /** Icons only, when a task panel narrows the page (design-final p02/01). */
  compact?: boolean;
  menu: TaskToolbarMenu;
  onMenuChange: Dispatch<SetStateAction<TaskToolbarMenu>>;
}) {
  const t = useT();
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const triggers = useRef<Partial<Record<DirectTool["key"], HTMLButtonElement>>>({});
  const activeKey = menu === "actions" ? null : menu;
  const shown = tools.find((tool) => tool.key === activeKey);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [fromKeyboard, setFromKeyboard] = useState(false);
  const cancelClose = useCallback(() => clearTimeout(timer.current), []);
  useEffect(() => cancelClose, [cancelClose]);
  const anchor = () => activeKey ? triggers.current[activeKey] ?? null : null;
  const location = () => anchor()?.getBoundingClientRect() ?? null;

  useEffect(() => {
    if (!activeKey) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !group.current?.contains(event.target)) {
        cancelClose();
        onMenuChange((current) => current === activeKey ? null : current);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (group.current?.contains(document.activeElement)) {
        event.preventDefault();
        event.stopPropagation();
        triggers.current[activeKey]?.focus({ preventScroll: true });
      }
      onMenuChange((current) => current === activeKey ? null : current);
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape);
    };
  }, [activeKey, cancelClose, onMenuChange]);

  function leave(event: React.PointerEvent) {
    if (event.pointerType !== "mouse" || !activeKey) return;
    cancelClose();
    timer.current = setTimeout(() => {
      if (panel.current?.contains(document.activeElement)) return;
      onMenuChange((current) => current === activeKey ? null : current);
    }, 240);
  }

  return <div ref={group} className="flex shrink-0 items-center gap-0.5" data-task-direct-tools
    onPointerLeave={leave}>
    {tools.map(({ key, label, icon: Icon, count }) => (
      <button key={key} ref={(node) => { if (node) triggers.current[key] = node; }} type="button"
        aria-label={t(label)} aria-expanded={activeKey === key} aria-controls={activeKey === key ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          cancelClose();
          setFromKeyboard(false);
          onMenuChange(key);
        }}
        onKeyDown={(event) => {
          if (!["Enter", " ", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          cancelClose();
          if (activeKey === key && panel.current) {
            panel.current.querySelector<HTMLElement>("select,input,button")?.focus({ preventScroll: true });
            return;
          }
          setFromKeyboard(true);
          onMenuChange(key);
        }}
        onClick={(event) => {
          cancelClose();
          setFromKeyboard(event.detail === 0);
          onMenuChange(key);
        }}
        className={`flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small outline-none transition-[color,background-color,scale] duration-120 ease-out hover:bg-elevated hover:text-text active:scale-[0.97] focus-visible:ring-1 focus-visible:ring-border-strong ${activeKey === key || count ? "bg-elevated text-text" : "text-muted"}`}>
        <Icon size={14} aria-hidden /><span className={compact ? "sr-only" : "max-[600px]:sr-only"}>{t(label)}</span>
        {count > 0 && <span className="text-caption tabular-nums text-accent">{count}</span>}
      </button>
    ))}
    {shown && <FloatingPanel key={shown.key} rect={location} context={anchor}
      initialFocus={fromKeyboard ? "select,input,button" : undefined}
      style={{ width: shown.width }} className="tacos-popover-enter z-[80] origin-top overflow-y-auto rounded-xl bg-overlay p-1.5 text-body shadow-[var(--shadow-popover)]">
      <div id={id} ref={panel} role="region" aria-label={t(shown.label)}
        onPointerEnter={cancelClose}
        onBlur={(event) => {
          if (event.relatedTarget instanceof Node && !group.current?.contains(event.relatedTarget)) {
            onMenuChange((current) => current === shown.key ? null : current);
          }
        }}>
        {shown.key !== "display" && <div className="px-2 py-1 text-small font-medium text-muted">{t(shown.label)}</div>}
        {shown.panel}
      </div>
    </FloatingPanel>}
  </div>;
}

const EMPTY_FILTER: ViewFilter = { key: "status", op: "is", value: "" };

export function isActiveFilter(filter: ViewFilter) {
  return filter.op === "empty" || filter.op === "not_empty" || Boolean(filter.value?.trim());
}

export function TaskViewBar({
  phoneCollapsed = false,
  workspaceId,
  view,
  onChange,
  fields,
  issues,
  manageFields,
  onFieldsChanged,choices:filterChoices,
  leading,
  displayOptions,
  menu,
  onMenuChange,
  trailing,
  headerStart,
  headerEnd,
  projectInset = false,
  inlineViewTools = false,
  onNewTask,
  onExport,
  exportDisabled,
  onToggleSelection,
  selecting,
  pageHead,
  headSlot,
}: {
  /** The Tasks page header (design-final p02, p05): title and actions, then the view tabs with
   * Filter, Sort and Display on the right. */
  pageHead?: { title: string; tabs: PageTab[] };
  /** A slot outside the list (the project's tabs row) to portal the tools into; null until it mounts. */
  headSlot?: HTMLElement | null;
  phoneCollapsed?: boolean;
  workspaceId: string;
  view: TaskView;
  onChange: (next: TaskView) => void;
  fields: TaskField[];
  issues: IssueWithLabels[];
  manageFields: boolean;
  onFieldsChanged: () => void;
  choices?:{projects:string[];members:{id:string;displayName:string}[]};
  leading?: ReactNode;
  displayOptions: ReactNode;
  menu: TaskToolbarMenu;
  onMenuChange: Dispatch<SetStateAction<TaskToolbarMenu>>;
  trailing?: ReactNode;
  headerStart?: ReactNode;
  projectInset?: boolean;
  inlineViewTools?: boolean;
  headerEnd?: ReactNode;
  onNewTask?: () => void;
  onExport?: () => void;
  exportDisabled?: boolean;
  onToggleSelection?: () => void;
  selecting?: boolean;
}) {
  const t = useT();
  const {confirm, toast, phoneTaskToolsOpen} = useUI();
  const visibleWidth = useDetailVisibleWidth();
  const spaceCollapsed = visibleWidth !== null && visibleWidth < 560;
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const [options, setOptions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldManagerOpen, setFieldManagerOpen] = useState(false);
  const [draftFilter, setDraftFilter] = useState<ViewFilter>(EMPTY_FILTER);
  const [draftDirection, setDraftDirection] = useState<"asc" | "desc">("asc");

  const keys = [
    ...BUILTIN_KEYS.map((key) => ({ key: key as string, label: t(BUILTIN_LABEL[key]) })),
    ...fields.map((field) => ({ key: fieldKey(field.id), label: field.name })),
  ];
  const keySelect = (value: string, onPick: (next: string) => void, placeholder = false) => (
    <select aria-label={t("Field")} value={value} onChange={(event) => onPick(event.target.value)}
      className={`${inputClass} ${inlineViewTools ? "flex-1" : ""}`}>
      {placeholder && <option value="" disabled>{t("Choose")}</option>}
      {keys.map((key) => (
        <option key={key.key} value={key.key}>
          {key.label}
        </option>
      ))}
    </select>
  );

  const setFilter = (index: number, patch: Partial<ViewFilter>) =>
    onChange({
      ...view,
      filters: view.filters.map((filter, at) => (at === index ? { ...filter, ...patch } : filter)),
    });

  async function addField() {
    const result = await createTaskFieldAction(workspaceId, {
      name,
      type,
      options: options.split(/[,，\n]/),
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setName("");
    setOptions("");
    onFieldsChanged();
  }

  async function removeField(id: string) {
    const impact = await taskFieldImpactAction(workspaceId,id);
    if(!impact.ok){setError(impact.error);return;}
    if(!await confirm(t("Disable this field on {count} tasks?",{count:impact.data}),{ body: t("Values are kept and can be restored."), action: t("Disable") }))return;
    const result = await deleteTaskFieldAction(workspaceId, id);
    if (result.ok) {onFieldsChanged();toast(t("Field disabled"),{label:t("Undo"),run:async()=>{const restored=await restoreTaskFieldAction(workspaceId,id);if(!restored.ok)setError(restored.error);else onFieldsChanged();}});}
    else setError(result.error);
  }

  function updateDraftFilter(patch: Partial<ViewFilter>) {
    const next = { ...draftFilter, ...patch };
    if (!isActiveFilter(next)) { setDraftFilter(next); return; }
    onChange({ ...view, filters: [...view.filters, next] });
    setDraftFilter(EMPTY_FILTER);
  }

  function filterRow(filter: ViewFilter, key: string | number, patch: (next: Partial<ViewFilter>) => void, remove?: () => void) {
    const choices = choicesFor(filter.key, fields, issues, t, filterChoices);
    const needsValue = filter.op !== "empty" && filter.op !== "not_empty";
    const valueType = inputType(filter.key, fields);
    return <div key={key} data-task-filter-row={remove ? "existing" : "draft"} className={`flex items-center gap-1 ${inlineViewTools ? "" : "flex-wrap"}`}>
      <select aria-label={t("Field")} value={filter.key} className={`${inputClass} ${inlineViewTools ? "w-[32%]" : ""}`}
        onChange={(event) => patch({ key: event.target.value, value: "" })}>
        {keys.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label={t("Condition")} value={filter.op} className={`${inputClass} ${inlineViewTools ? "w-[28%]" : ""}`}
        onChange={(event) => patch({ op: event.target.value as FilterOp })}>
        {(Object.keys(OP_LABEL) as FilterOp[]).map((op) => <option key={op} value={op}>{t(OP_LABEL[op])}</option>)}
      </select>
      {needsValue && (choices
        ? <select aria-label={t("Value")} value={filter.value ?? ""} className={`${inputClass} flex-1 ${!filter.value ? "text-faint" : ""}`}
            onChange={(event) => patch({ value: event.target.value })}>
            <option value="" disabled>{t("Choose")}</option>
            {choices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        : <DebouncedInput aria-label={t("Value")} type={valueType}
            value={filter.value ?? ""} onCommit={(value) => patch({ value })} className={`${inputClass} flex-1${valueType === "number" || valueType === "date" ? " tabular-nums" : ""}`} />)}
      {remove && <button type="button" aria-label={t("Remove filter")} onClick={remove}
        className="ml-auto shrink-0 text-faint hover:text-text"><X size={12} aria-hidden /></button>}
    </div>;
  }

  const filterOptions = (
    <div data-task-filters className={`space-y-1.5 text-small ${inlineViewTools ? "px-2 pb-2 pt-1" : "p-2"}`}>
      {view.filters.map((filter, index) => filterRow(filter, index, (patch) => setFilter(index, patch),
        () => onChange({ ...view, filters: view.filters.filter((_, at) => at !== index) })))}
      {inlineViewTools
        ? view.filters.every(isActiveFilter) && filterRow(draftFilter, "draft", updateDraftFilter)
        : <button type="button"
            onClick={() => onChange({ ...view, filters: [...view.filters, EMPTY_FILTER] })}
            className="flex items-center gap-1 text-muted hover:text-text">
            <Plus size={12} /> {t("Add filter")}
          </button>}
    </div>
  );
  const sortDirection = (value: "asc" | "desc", onPick: (next: "asc" | "desc") => void) => (
    <select aria-label={t("Direction")} value={value} className={inputClass}
      onChange={(event) => onPick(event.target.value === "desc" ? "desc" : "asc")}>
      <option value="asc">{t("Ascending")}</option>
      <option value="desc">{t("Descending")}</option>
    </select>
  );
  const setSort = (index: number, change: Partial<TaskView["sort"][number]>) =>
    onChange({ ...view, sort: view.sort.map((sort, at) => at === index ? { ...sort, ...change } : sort) });

  const sortOptions = (
    <div data-task-sorts className={`space-y-1.5 text-small ${inlineViewTools ? "px-2 pb-2 pt-1" : "p-2"}`}>
      {view.sort.map((sort, index) => (
        <div key={index} data-task-sort-row="existing" className="flex items-center gap-1">
          {keySelect(sort.key, (key) => setSort(index, { key }))}
          {sortDirection(sort.dir, (dir) => setSort(index, { dir }))}
          <button type="button" aria-label={t("Remove sort")}
            onClick={() => onChange({ ...view, sort: view.sort.filter((_, at) => at !== index) })}
            className="ml-auto shrink-0 text-faint hover:text-text">
            <X size={12} aria-hidden />
          </button>
        </div>
      ))}
      {inlineViewTools ? (
        <div data-task-sort-row="draft" className="flex items-center gap-1">
          {keySelect("", (key) => {
            if (!key) return;
            onChange({ ...view, sort: [...view.sort, { key, dir: draftDirection }] });
            setDraftDirection("asc");
          }, true)}
          {sortDirection(draftDirection, setDraftDirection)}
        </div>
      ) : (
        <button type="button"
          onClick={() => onChange({ ...view, sort: [...view.sort, { key: "dueDate", dir: "asc" }] })}
          className="flex items-center gap-1 text-muted hover:text-text">
          <Plus size={12} /> {t("Add sort")}
        </button>
      )}
    </div>
  );

  const activeFilters = view.filters.filter(isActiveFilter);
  const activeFilterView = { ...view, filters: activeFilters };
  const directTools = [
    { key: "filter", label: "Filter", icon: pageHead ? ListFilter : Filter, width: 344, panel: filterOptions, count: 0 }, // the chips under the bar show the filters (p19/02)
    { key: "sort", label: "Sort", icon: ArrowDownUp, width: 300, panel: sortOptions, count: view.sort.length },
    { key: "display", label: "Display", icon: SlidersHorizontal, width: 300, panel: displayOptions, count: 0 },
  ] as const;
  const filters = inlineViewTools && activeFilters.length ? filterSummary(activeFilterView, fields, issues, t, filterChoices) : null;
  const compactFilters = filters && activeFilters.length > 1
    ? `${filterSummary({ ...view, filters: activeFilters.slice(0, 1) }, fields, issues, t, filterChoices)} +${activeFilters.length - 1}`
    : filters;

  const filtersChip = filters && (
    <div data-task-active-filters title={filters}
        className="flex min-w-0 max-w-[min(100%,220px)] items-center gap-1 rounded-md bg-elevated pl-1.5 text-caption text-muted">
        <button type="button" className="min-w-0 truncate py-1 text-left tabular-nums hover:text-text"
          onClick={() => onMenuChange("filter")}>{compactFilters}</button>
        <button type="button" title={t("Clear filters")} aria-label={t("Clear filters")}
          onClick={() => { onMenuChange(null); onChange({ ...view, filters: [] }); }}
          className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-active hover:text-text"><X size={12} aria-hidden /></button>
    </div>
  );
  const fieldManager = manageFields && <TaskFieldManager workspaceId={workspaceId} open={fieldManagerOpen} onOpenChange={setFieldManagerOpen}/>;
  const moreMenu = (
        <Menu
          width={menu === "filter" ? 420 : menu === "display" ? 340 : 300}
          align="right"
          open={inlineViewTools ? menu === "actions" : menu !== null} menuPage={inlineViewTools && menu !== "actions" ? null : menu}
          onOpenChange={(open) => {
            if (open) onMenuChange("actions");
            else onMenuChange((current) => !inlineViewTools || current === "actions" ? null : current);
          }}
          triggerClassName="flex size-[26px] items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text"
          trigger={<><MoreHorizontal size={14} aria-hidden /><span className="sr-only">{t("More actions")}</span></>}
        >
          {(close) => !inlineViewTools && menu && menu !== "actions" ? (
            <>
              <MenuItem onSelect={() => onMenuChange("actions")}><ChevronLeft size={14} aria-hidden />{t(menu === "filter" ? "Filter" : menu === "sort" ? "Sort" : "Display")}</MenuItem>
              <MenuSeparator />
              {menu === "filter" ? filterOptions : menu === "sort" ? sortOptions : displayOptions}
            </>
          ) : (<>
            {!inlineViewTools && <>
            <MenuItem onSelect={() => onMenuChange("filter")}><Filter size={14} aria-hidden />{t("Filter")}{view.filters.length > 0 && <span className="text-caption tabular-nums text-accent">{view.filters.length}</span>}<ChevronRight className="ml-auto text-faint" size={13} aria-hidden /></MenuItem>
            <MenuItem onSelect={() => onMenuChange("sort")}><ArrowDownUp size={14} aria-hidden />{t("Sort")}{view.sort.length > 0 && <span className="text-caption tabular-nums text-accent">{view.sort.length}</span>}<ChevronRight className="ml-auto text-faint" size={13} aria-hidden /></MenuItem>
            <MenuItem onSelect={() => onMenuChange("display")}><SlidersHorizontal size={14} aria-hidden />{t("Display")}<ChevronRight className="ml-auto text-faint" size={13} aria-hidden /></MenuItem>
            <MenuSeparator />
            </>}
            {onNewTask && headSlot === undefined && <MenuItem onSelect={() => { close(); onNewTask(); }}><Plus size={14} aria-hidden />{t("New task")}</MenuItem>}
            {onToggleSelection && <MenuItem onSelect={() => { close(); onToggleSelection(); }}>{t(selecting ? "Exit selection" : "Select tasks")}</MenuItem>}
            {onExport && <MenuItem disabled={exportDisabled} onSelect={() => { close(); onExport(); }}>{t("Export all filtered tasks")}</MenuItem>}
            {manageFields && <MenuItem onSelect={() => { close(); setFieldManagerOpen(true); }}>{t("Manage fields")}</MenuItem>}
            {manageFields && <>
              <MenuSeparator />
              <div data-task-fields className="space-y-1.5 p-2 text-small">
              {fields.map((field) => (
                <div key={field.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-text">{field.name}</span>
                  <span className="shrink-0 text-faint">{t(TYPE_LABEL[field.type])}</span>
                  <button
                    type="button"
                    aria-label={t("Delete field")}
                    onClick={() => void removeField(field.id)}
                    className="shrink-0 text-faint hover:text-danger"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
              <div className="mt-2 flex items-center gap-1">
                <input
                  data-task-field-name
                  value={name}
                  placeholder={t("Field name")}
                  onChange={(event) => setName(event.target.value)}
                  className={`${inputClass} flex-1`}
                />
                <select
                  data-task-field-type
                  value={type}
                  onChange={(event) => setType(event.target.value as FieldType)}
                  className={inputClass}
                >
                  {FIELD_TYPES.map((value) => (
                    <option key={value} value={value}>
                      {t(TYPE_LABEL[value])}
                    </option>
                  ))}
                </select>
              </div>
              {type === "select" && (
                <input
                  data-task-field-options
                  value={options}
                  placeholder={t("Options, separated by commas")}
                  onChange={(event) => setOptions(event.target.value)}
                  className={`${inputClass} w-full`}
                />
              )}
              <button
                type="button"
                data-task-field-add
                onClick={() => void addField()}
                className="flex items-center gap-1 text-muted hover:text-text"
              >
                <Plus size={12} /> {t("Add field")}
              </button>
              {error && <div className="text-danger">{t(error)}</div>}
              </div>
            </>}
          </>)}
        </Menu>
  );
  if (headSlot !== undefined) {
    // design-final p07/01: in a project the tools sit in the project's tabs row, Sort only once used.
    return headSlot ? createPortal(
      <div data-task-view-bar data-task-tab-tools className="flex min-w-0 items-center gap-1">
        {headerStart}{filtersChip}{leading}
        <TaskDirectTools tools={directTools.filter((tool) => tool.key !== "sort" || tool.count > 0)} menu={menu} onMenuChange={onMenuChange} />
        {headerEnd}{trailing}{fieldManager}{moreMenu}
        {onNewTask && <button type="button" data-testid="project-new-task" onClick={onNewTask} className={`${PRIMARY_BTN} ml-1`}><Plus />{t("New task")}</button>}
      </div>, headSlot) : null;
  }
  if (pageHead) {
    const compact = visibleWidth !== null && visibleWidth < 760;
    return (
      <div data-task-view-bar data-task-page-head style={{ maxWidth: visibleWidth ?? undefined }}>
        <PageHead
          title={t(pageHead.title)}
          tabs={pageHead.tabs.map((tab) => ({ ...tab, label: t(tab.label) }))}
          actions={<>{headerEnd}{trailing}{fieldManager}{moreMenu}</>}
          tabsRight={<>{leading}<TaskDirectTools tools={compact ? directTools.filter((tool) => tool.key !== "sort" || tool.count > 0) : directTools} menu={menu} onMenuChange={onMenuChange} compact={compact} /></>}
        />
      </div>
    );
  }

  return (
    <div data-task-view-bar style={{ maxWidth: visibleWidth ?? undefined }} className={`flex ${headerStart ? "min-h-12" : "min-h-10"} shrink-0 flex-wrap items-center gap-1 ${projectInset ? `${PAGE_INSET} py-3.5` : `border-b border-border py-1 ${HEADER_INSET}`} ${phoneCollapsed && !phoneTaskToolsOpen && view.filters.length === 0 ? spaceCollapsed ? "hidden" : "max-[600px]:hidden" : ""}`}>
      {headerStart}
      {inlineViewTools && <TaskDirectTools tools={directTools} menu={menu} onMenuChange={onMenuChange} />}
      {filtersChip}
      {leading}
      <span className="flex-1" />
      {headerEnd}
      {trailing}
      {fieldManager}
      {moreMenu}
    </div>
  );
}
