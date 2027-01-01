"use client";

import { DebouncedInput } from "./ui/debounced-input";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Search, X } from "lucide-react";
import { useUI } from "@/components/ui-context";
import { ICON_BTN, PRIMARY_BTN } from "@/components/ui/page-head";
import { LayoutToggle } from "@/components/issue-layout";
import { useT } from "@/components/i18n-context";
import { SEARCH_FIELD } from "@/lib/page-chrome";

function buildUrl(over: Record<string, string | undefined>) {
  const url = new URL(window.location.href);
  for (const [key, val] of Object.entries(over)) {
    if (val) url.searchParams.set(key, val);
    else url.searchParams.delete(key);
  }
  return `${url.pathname}${url.search}${url.hash}`;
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
