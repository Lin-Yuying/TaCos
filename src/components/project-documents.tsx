"use client";

import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { useDetailSource } from "@/components/detail-navigation";
import { EntityRow } from "@/components/ui/entity-row";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { ArrowDownUp, FileText, Filter, Lock, Search, X } from "lucide-react";
import { createPortal } from "react-dom";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { ICON_BTN, PRIMARY_BTN } from "@/components/ui/page-head";
import { Menu, MenuItem } from "@/components/menu";
import { EmptyState } from "@/components/ui/empty-state";
import { NewPageMenu } from "@/components/new-page-menu";
import type { PageEditor, PageSummary } from "@/lib/pages";
import { useLocale, useT } from "@/components/i18n-context";
import { PROJECT_TOOLBAR_SEARCH } from "@/lib/page-chrome";
import { useUI } from "@/components/ui-context";


const FILTERS = [
  ["all", "All"], ["private", "Private"], ["shared", "Shared"],
] as const;
const SORTS = [
  ["original", "Default order"], ["updated", "Recently updated"], ["created", "Recently created"], ["title", "Title"],
] as const;
type DocFilter = typeof FILTERS[number][0];
type DocSort = typeof SORTS[number][0];

function sortSiblings(pages: PageSummary[], sort: DocSort, locale: string): PageSummary[] {
  if (sort === "original") return pages;
  const ids = new Set(pages.map((page) => page.id));
  const branches = new Map<string | null, PageSummary[]>();
  for (const page of pages) {
    const parent = page.parentId && ids.has(page.parentId) ? page.parentId : null;
    const siblings = branches.get(parent) ?? [];
    siblings.push(page);
    branches.set(parent, siblings);
  }
  for (const siblings of branches.values()) siblings.sort((a, b) => sort === "title"
    ? a.title.localeCompare(b.title, locale)
    : sort === "created" ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt));
  const result: PageSummary[] = [];
  const stack = [...(branches.get(null) ?? [])].reverse();
  while (stack.length) {
    const page = stack.pop()!;
    result.push(page);
    const children = branches.get(page.id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return result;
}

const SORT_LABEL: Record<DocSort, string> = { original: "Default order", updated: "Last edited", created: "Created", title: "Title" };

/** design-final p07/03: "Today 09:12", "Yesterday", then the date. */
function editedLabel(iso: string, locale: string, t: (text: string) => string) {
  const at = new Date(iso);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (at.getTime() >= start) return `${t("Today")} ${clock}`;
  if (at.getTime() >= start - 86_400_000) return t("Yesterday");
  return at.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

export function ProjectDocuments({
  workspaceId,
  projectId,
  projectName,
  pages,
  owners,
  currentUserId,
  headSlot,
}: {
  workspaceId: string;
  projectId: string;
  projectName: string;
  pages: PageSummary[];
  /** Who created each document: the "Owner" column (annotations 2026-12-05, p09). */
  owners: Record<string, PageEditor>;
  currentUserId: string;
  /** The project's tabs row, where the sort, search and New document go (design-final p07/03). */
  headSlot: HTMLElement | null;
}) {
  const t = useT();
  const locale = useLocale();
  const { openPage } = useUI();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState<DocFilter>("all");
  const [sort, setSort] = useState<DocSort>("updated");
  const needle = query.trim().toLocaleLowerCase();
  const ordered = useMemo(() => sortSiblings(pages, sort, locale), [pages, sort, locale]);
  const shown = ordered.filter((page) =>
    (filter === "all" || page.shared === (filter === "shared")) &&
    (!needle || page.title.toLocaleLowerCase().includes(needle)));
  const resultsFiltered = Boolean(needle || filter !== "all");

  const scroller=useRef<HTMLDivElement>(null);useScrollMemory(scroller,`project-documents.${projectId}`);

  useDetailSource("document", shown.map((page) => page.id), [projectName]);
  const tools = (
    <div data-project-doc-toolbar className="flex min-w-0 items-center gap-1">
      {searching || query ? (
        <label className={`${PROJECT_TOOLBAR_SEARCH} w-[190px]`}>
          <Search size={13} className="shrink-0 text-faint" aria-hidden />
          <input autoFocus={!query} aria-label={t("Search documents")} placeholder={t("Search documents")} value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && !query) setSearching(false); }}
            className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint outline-none" />
          <button type="button" onClick={() => { setQuery(""); setSearching(false); }} aria-label={t("Clear search")} className="shrink-0 text-faint hover:text-text"><X size={12} /></button>
        </label>
      ) : (
        <button type="button" aria-label={t("Search documents")} title={t("Search documents")} onClick={() => setSearching(true)} className={ICON_BTN}><Search /></button>
      )}
      <Menu width={200} align="right" ariaLabel={t("Show")}
        triggerClassName={`flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small hover:bg-elevated hover:text-text ${filter !== "all" ? "bg-elevated text-text" : "text-muted"}`}
        trigger={<><Filter size={14} aria-hidden /><span className="sr-only">{t("Filter")}</span>{filter !== "all" && <span>{t(FILTERS.find(([value]) => value === filter)![1])}</span>}</>}>
        {(close) => FILTERS.map(([value, label]) => <MenuItem key={value} active={filter === value}
          onSelect={() => { setFilter(value); close(); }}>{t(label)}</MenuItem>)}
      </Menu>
      <Menu width={200} align="right" ariaLabel={t("Sort")}
        triggerClassName="flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted hover:bg-elevated hover:text-text"
        trigger={<><ArrowDownUp size={14} aria-hidden />{t(SORT_LABEL[sort])}</>}>
        {(close) => SORTS.map(([value]) => <MenuItem key={value} active={sort === value}
          onSelect={() => { setSort(value); close(); }}>{t(SORT_LABEL[value])}</MenuItem>)}
      </Menu>
      <span className="ml-1"><NewPageMenu workspaceId={workspaceId} projectId={projectId} onCreated={openPage} className={PRIMARY_BTN} /></span>
    </div>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {headSlot && createPortal(tools, headSlot)}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2">
        {shown.length === 0 ? (
          <EmptyState icon={<FileText size={16} />} title={t(resultsFiltered ? "No matching documents" : "No documents yet")} />
        ) : (
          <div className="pb-8 pt-3">
            <div aria-hidden className="flex h-[30px] items-center gap-2.5 pl-[44px] pr-[52px] text-small text-faint">
              <span className="min-w-0 flex-1">{t("Name")}</span>
              <span className="w-[200px] shrink-0">{t("Owner")}</span>
              <span className="w-[100px] shrink-0 text-right">{t("Edited")}</span>
            </div>
            <div className="mt-1 flex flex-col [--page-gutter:10px]">
            {shown.map((page) => {
              const editor = owners[page.id];
              return (
              <EntityRow key={page.id} kind="document" id={page.id} title={page.title} placement="directory">
            <Link
                href={`/${workspaceId}/docs/${page.id}`}
                data-testid="project-document-row"
                onClick={(event) => {
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                  event.preventDefault();
                  openPage(page.id);
                }}
                style={{ paddingLeft: 12 + page.depth * 18 }}
                className="flex h-11 items-center gap-2.5 rounded-lg pr-[52px] text-body text-text transition-colors hover:bg-active"
              >
                <span className="flex w-4 shrink-0 justify-center text-body">
                  {page.icon ?? <FileText size={16} className="text-muted" />}
                </span>
                <span className="ml-2 min-w-0 flex-1 truncate">{page.title}</span>
                {!page.shared && <Lock size={12} className="shrink-0 text-faint" aria-label={t("Private")} />}
                <span className="flex w-[200px] shrink-0 items-center gap-2 truncate text-small text-muted">
                  {editor && <>{editor.agent ? <AgentFace size={18} /> : <AssigneeAvatar displayName={editor.displayName} avatar={editor.avatar} size={18} />}
                    <span className="truncate">{editor.id === currentUserId ? t("You") : editor.displayName}</span></>}
                </span>
                <time dateTime={page.updatedAt} data-project-doc-updated className="w-[100px] shrink-0 whitespace-nowrap text-right text-small tabular-nums text-muted" suppressHydrationWarning>
                  {editedLabel(page.updatedAt, locale, t)}
                </time>
              </Link>
            </EntityRow>
              );
            })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
