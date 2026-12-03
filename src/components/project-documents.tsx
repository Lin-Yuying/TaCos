"use client";

import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { useDetailSource } from "@/components/detail-navigation";
import { EntityRow } from "@/components/ui/entity-row";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { ArrowDownUp, ChevronLeft, ChevronRight, FileText, Filter, Lock, MoreHorizontal, Search, SlidersHorizontal, Users, X } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { EmptyState } from "@/components/ui/empty-state";
import { NewPageMenu } from "@/components/new-page-menu";
import { timeAgo } from "@/lib/format";
import type { PageSummary } from "@/lib/pages";
import { useLocale, useT } from "@/components/i18n-context";
import { PAGE_INSET, PROJECT_TAB_INSET, PROJECT_TOOLBAR_SEARCH, PROJECT_TOOLBAR_TITLE } from "@/lib/page-chrome";
import { useUI } from "@/components/ui-context";

import { useStoredJson } from "@/lib/use-stored-json";

const FILTERS = [
  ["all", "All"], ["private", "Private"], ["shared", "Shared"],
] as const;
const SORTS = [
  ["original", "Default order"], ["updated", "Recently updated"], ["created", "Recently created"], ["title", "Title"],
] as const;
const FIELDS = [
  ["visibility", "Visibility"], ["updated", "Updated"], ["created", "Created"],
] as const;
const DEFAULT_FIELDS = { visibility: true, updated: true, created: false };
type DocMenu = "actions" | "filter" | "sort" | "display" | null;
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

export function ProjectDocuments({
  workspaceId,
  projectId,
  projectName,
  pages,
}: {
  workspaceId: string;
  projectId: string;
  projectName: string;
  pages: PageSummary[];
}) {
  const t = useT();
  const locale = useLocale();
  const { openPage, scope } = useUI();
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<DocMenu>(null);
  const [filter, setFilter] = useState<DocFilter>("all");
  const [sort, setSort] = useState<DocSort>("original");
  const [fields, setFields] = useStoredJson(`tacos.project-documents.display.${scope}.${projectId}`, DEFAULT_FIELDS);
  const needle = query.trim().toLocaleLowerCase();
  const ordered = useMemo(() => sortSiblings(pages, sort, locale), [pages, sort, locale]);
  const shown = ordered.filter((page) =>
    (filter === "all" || page.shared === (filter === "shared")) &&
    (!needle || page.title.toLocaleLowerCase().includes(needle)));
  const resultsFiltered = Boolean(needle || filter !== "all");

  const scroller=useRef<HTMLDivElement>(null);useScrollMemory(scroller,`project-documents.${projectId}`);

  useDetailSource("document", shown.map((page) => page.id), [projectName]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={`shrink-0 ${PROJECT_TAB_INSET}`}>
        <div data-project-doc-toolbar className="relative -top-1 flex min-h-[34px] flex-wrap items-center gap-1">
          <div className={PROJECT_TOOLBAR_TITLE}>
            <h2 className="text-lead font-semibold tracking-tight">{t("Documents")}</h2>
            <span className="rounded-[5px] bg-elevated px-1.5 text-caption text-muted tabular-nums">
              {resultsFiltered ? `${shown.length} / ${pages.length}` : pages.length}
            </span>
          </div>
          <div className="ml-auto flex min-w-0 max-w-full items-center gap-2">
            <label className={PROJECT_TOOLBAR_SEARCH}>
              <Search size={13} className="shrink-0 text-faint" aria-hidden />
              <input aria-label={t("Search documents")} placeholder={t("Search documents")} value={query} onChange={(event) => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint outline-none" />
              {query && <button type="button" onClick={() => setQuery("")} aria-label={t("Clear search")} className="shrink-0 text-faint hover:text-text"><X size={12} /></button>}
            </label>
            <div className="flex shrink-0 items-center justify-end gap-1 @min-[860px]:w-[165px]">
              <NewPageMenu workspaceId={workspaceId} projectId={projectId} onCreated={openPage} />
              <Menu width={200} align="right" ariaLabel={t("More actions")} open={menu !== null} menuPage={menu}
                onOpenChange={(open) => setMenu(open ? "actions" : null)}
                triggerClassName="flex size-[26px] items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-text"
                trigger={<MoreHorizontal size={14} aria-hidden />}>
                {(close) => menu && menu !== "actions" ? (
                  <>
                    <MenuItem onSelect={() => setMenu("actions")}><ChevronLeft size={14} aria-hidden />{t(menu === "filter" ? "Filter" : menu === "sort" ? "Sort" : "Display")}</MenuItem>
                    <div className="my-1 border-t border-border" />
                    {menu === "filter" ? FILTERS.map(([value, label]) => <MenuItem key={value} active={filter === value}
                      onSelect={() => { setFilter(value); close(); }}>{t(label)}</MenuItem>)
                      : menu === "sort" ? SORTS.map(([value, label]) => <MenuItem key={value} active={sort === value}
                        onSelect={() => { setSort(value); close(); }}>{t(label)}</MenuItem>)
                      : FIELDS.map(([field, label]) => <MenuItem key={field} active={fields[field]}
                        onSelect={() => setFields((current) => ({ ...current, [field]: !current[field] }))}>{t(label)}</MenuItem>)}
                  </>
                ) : (
                  <>
                    <MenuItem onSelect={() => setMenu("filter")}><Filter size={14} aria-hidden />{t("Filter")}{filter !== "all" && <span className="text-accent">1</span>}<ChevronRight size={13} className="ml-auto text-faint" aria-hidden /></MenuItem>
                    <MenuItem onSelect={() => setMenu("sort")}><ArrowDownUp size={14} aria-hidden />{t("Sort")}{sort !== "original" && <span className="text-accent">1</span>}<ChevronRight size={13} className="ml-auto text-faint" aria-hidden /></MenuItem>
                    <MenuItem onSelect={() => setMenu("display")}><SlidersHorizontal size={14} aria-hidden />{t("Display")}<ChevronRight size={13} className="ml-auto text-faint" aria-hidden /></MenuItem>
                  </>
                )}
              </Menu>
            </div>
          </div>
        </div>

      </div>
      <div ref={scroller} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${PAGE_INSET}`}>
        {shown.length === 0 ? (
          <EmptyState icon={<FileText size={16} />} title={t(resultsFiltered ? "No matching documents" : "No documents yet")} />
        ) : (
          <div className="mt-5 space-y-0.5 pb-8">
            {shown.map((page) => (
              <EntityRow key={page.id} kind="document" id={page.id} title={page.title}>
            <Link
                href={`/${workspaceId}/docs/${page.id}`}
                onClick={(event) => {
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                  event.preventDefault();
                  openPage(page.id);
                }}
                style={{ paddingLeft: 8 + page.depth * 18 }}
                className="flex items-center gap-2 rounded-md py-1.5 pr-2 text-body text-text transition-colors hover:bg-elevated/60"
              >
                <span className="flex w-4 shrink-0 justify-center text-body">
                  {page.icon ?? <FileText size={13} className="text-faint" />}
                </span>
                <span className="min-w-0 truncate">{page.title}</span>
                <span className="ml-auto flex shrink-0 items-center gap-x-2 text-caption text-faint">
                  {fields.visibility && <span className="flex items-center gap-1 whitespace-nowrap">
                    {page.shared ? <Users size={11} /> : <Lock size={11} />}
                    {page.shared ? t("Shared") : t("Private")}
                  </span>}
                  {fields.created && <time title={t("Created")} dateTime={page.createdAt} data-project-doc-created className="min-w-9 whitespace-nowrap text-right tabular-nums" suppressHydrationWarning>{timeAgo(page.createdAt, locale)}</time>}
                  {fields.updated && <time title={t("Updated")} dateTime={page.updatedAt} data-project-doc-updated className="min-w-9 whitespace-nowrap text-right tabular-nums" suppressHydrationWarning>{timeAgo(page.updatedAt, locale)}</time>}
                </span>
              </Link>
            </EntityRow>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
