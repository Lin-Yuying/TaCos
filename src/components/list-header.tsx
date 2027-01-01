"use client";

import { DebouncedInput } from "./ui/debounced-input";
import { Menu, MenuItem } from "@/components/menu";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Plus, Search, X } from "lucide-react";
import { useUI } from "@/components/ui-context";
import { ICON_BTN, PRIMARY_BTN } from "@/components/ui/page-head";
import { LayoutToggle, useTaskResultCount } from "@/components/issue-layout";
import { STATUS_META } from "@/lib/constants";
import type { Status } from "@/lib/constants";
import { useT } from "@/components/i18n-context";
import { KBD, SEARCH_FIELD } from "@/lib/page-chrome";

type View = "all" | "active" | "open" | "agent" | "delegated" | Status;

const TITLES: Record<string, string> = {
  all: "All Tasks",
  active: "Active",
  open: "Open Tasks",
  agent: "Agent tasks",
  delegated: "Delegated tasks",
};
for (const status of ["in_progress", "todo", "done", "canceled"] as const) {
  TITLES[status] = STATUS_META[status].label;
}

// The three views that used to sit in the sidebar are quick filters in the header now;
// the sidebar keeps the four main queues (My Tasks, Open Tasks, All Tasks, Review).
const QUICK_VIEWS: {
  key: "all" | "active" | "unassigned" | "agent" | "delegated";
  label: string;
  group?: "agent";
  overrides: Record<string, string | undefined>;
}[] = [
  { key: "all", label: "All Tasks", overrides: { view: undefined, assignee: undefined } },
  { key: "active", label: "Active", overrides: { view: "active", assignee: undefined } },
  { key: "unassigned", label: "Unassigned", overrides: { view: undefined, assignee: "none" } },
  { key: "agent", label: "Agent tasks", group: "agent", overrides: { view: "agent", assignee: undefined } },
  { key: "delegated", label: "Delegated tasks", group: "agent", overrides: { view: "delegated", assignee: undefined } },
];

function buildUrl(over: Record<string, string | undefined>) {
    // Update only the requested filters. The saved view and any open task
    // panel are independent state in the same URL.
    const url = new URL(window.location.href);
    for (const [key, val] of Object.entries(over)) {
      if (val) url.searchParams.set(key, val);
      else url.searchParams.delete(key);
    }
    return `${url.pathname}${url.search}${url.hash}`;
}

export function TaskListHeading({
  view,
  label,
  count,
  projectName,
  assigneeParam,
  assigneeName,
}: {
  view: View | string;
  label: string;
  count: number;
  projectName?: string;
  assigneeParam?: string;
  assigneeName?: string;
}) {
  const t = useT();
  const router = useRouter();
  const matchingCount = useTaskResultCount(count);
  // Filtering by a person is what the header is actually about, so it replaces the
  // generic "All Issues" title instead of adding a second chip next to it.
  const heading =
    view === "all" && assigneeParam
      ? assigneeParam === "none"
        ? t("Unassigned")
        : assigneeParam === "me"
          ? t("My Tasks")
          : assigneeName
            ? t("{name}’s tasks", { name: assigneeName })
            : t("All Tasks")
      : t(TITLES[view] ?? "Tasks");
  const quickViewActive: Record<(typeof QUICK_VIEWS)[number]["key"], boolean> = {
    all: view === "all" && !assigneeParam,
    active: view === "active",
    unassigned: view === "all" && assigneeParam === "none",
    agent: view === "agent",
    delegated: view === "delegated",
  };

  const renderScope = (item: (typeof QUICK_VIEWS)[number], close: () => void) => (
    <MenuItem key={item.key} active={quickViewActive[item.key]} onSelect={() => {
      close();
      router.replace(buildUrl({ delegated: undefined, ...item.overrides }), { scroll: false });
    }}>{t(item.label)}</MenuItem>
  );

  return (
    <div className="mr-1.5 flex min-w-0 max-w-full items-center gap-2">
      <h1 data-task-quick-views className="min-w-0 max-w-[220px] text-lead font-semibold">
        <Menu
          width={204}
          ariaLabel={`${t("Task scope")}: ${heading}`}
          className="block min-w-0"
          triggerClassName="flex min-h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md text-left text-lead font-semibold text-text hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          trigger={<><span className="min-w-0 truncate" title={t("Task scope")}>{heading}</span><ChevronDown size={14} aria-hidden className="shrink-0 text-faint" /></>}
        >
          {(close) => (
            <>
              {QUICK_VIEWS.filter((item) => !item.group).map((item) => renderScope(item, close))}
              <div role="separator" className="my-1 border-t border-border" />
              <div role="group" aria-label={t("Agent")}>
                <div aria-hidden className="px-2 py-1 text-caption text-faint">{t("Agent")}</div>
                {QUICK_VIEWS.filter((item) => item.group === "agent").map((item) => renderScope(item, close))}
              </div>
            </>
          )}
        </Menu>
      </h1>
      {matchingCount > 0 && <span data-task-result-count className="shrink-0 text-small text-faint">{matchingCount}</span>}
      {projectName && (
        <span className="hidden max-w-[140px] shrink-0 truncate rounded-[5px] bg-elevated px-1.5 py-0.5 text-caption text-muted @min-[420px]:inline">
          {projectName}
        </span>
      )}
      {label && (
        <button
          type="button"
          onClick={() => router.replace(buildUrl({ label: undefined }), { scroll: false })}
          className="hidden max-w-[140px] shrink-0 items-center gap-1 truncate rounded-[5px] bg-elevated px-1.5 py-0.5 text-caption text-muted hover:text-text @min-[420px]:flex"
        >
          {t("label: {label}", { label })} <X size={11} className="shrink-0" />
        </button>
      )}
    </div>
  );
}

export function TaskListTools({ q }: { q: string }) {
  const t = useT();
  const router = useRouter();
  const [value, setValue] = useState(q);
  const [seenQ, setSeenQ] = useState(q);
  if (q !== seenQ) {
    setSeenQ(q);
    setValue(q);
  }
  return (
    <div className="flex min-w-0 max-w-full items-center gap-2">
      <div data-task-search className={`${SEARCH_FIELD} w-[clamp(118px,23cqw,190px)]`}>
          <Search size={14} className="shrink-0" />
          <DebouncedInput
            value={value}
            onCommit={(value)=>{setValue(value);router.replace(buildUrl({q:value.trim()||undefined}),{scroll:false});}}
            placeholder={t("Search tasks")}
            className="min-w-0 w-full bg-transparent text-small text-text placeholder:text-muted"
          />
          {value && (
            <button
              type="button"
              onClick={() => {
                setValue("");
                router.replace(buildUrl({ q: undefined }), { scroll: false });
              }}
              className="shrink-0 text-faint hover:text-muted"
            >
              <X size={12} />
            </button>
          )}
          {!value && <kbd className={KBD}>/</kbd>}
        </div>
        <LayoutToggle />
    </div>
  );
}

/** The Tasks page header's actions (design-final p02): layout, search, New task. Search opens a
 * field in place and stays open while it holds a query. */
export function TasksActions({ q }: { q: string }) {
  const t = useT();
  const { setComposerOpen } = useUI();
  const [searching, setSearching] = useState(Boolean(q));
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="contents max-[600px]:hidden"><LayoutToggle /></span>
      {searching ? <TaskSearchField q={q} onClose={() => setSearching(false)} /> : (
        <button type="button" aria-label={t("Search tasks")} title={t("Search tasks")} onClick={() => setSearching(true)} className={ICON_BTN}><Search /></button>
      )}
      <button type="button" data-testid="tasks-new" onClick={() => setComposerOpen(true)} className={`${PRIMARY_BTN} ml-1 px-2 @min-[520px]:px-3`} aria-label={t("New task")} title={t("New task")}><Plus /><span className="hidden @min-[520px]:inline">{t("New task")}</span></button>
    </div>
  );
}

function TaskSearchField({ q, onClose }: { q: string; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [value, setValue] = useState(q);
  return (
    <div data-task-search className={`${SEARCH_FIELD} w-[190px] max-[600px]:w-28`}>
      <Search size={14} className="shrink-0" />
      <DebouncedInput
        autoFocus
        value={value}
        onCommit={(next) => { setValue(next); router.replace(buildUrl({ q: next.trim() || undefined }), { scroll: false }); }}
        onKeyDown={(event) => { if (event.key === "Escape" && !value) onClose(); }}
        placeholder={t("Search tasks")}
        className="min-w-0 w-full bg-transparent text-small text-text placeholder:text-muted"
      />
      <button type="button" aria-label={t("Close search")} onClick={() => { setValue(""); router.replace(buildUrl({ q: undefined }), { scroll: false }); onClose(); }} className="shrink-0 text-faint hover:text-muted"><X size={12} /></button>
    </div>
  );
}
