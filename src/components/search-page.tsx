"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BOX, BTN_GHOST, LINE, LINE_SUB, NARROW_PAGE, SEC, SEC_TITLE } from "@/lib/page-chrome";
import { Bot, FileText, History, ListFilter, Search, User, Users, X } from "lucide-react";
import { useT, useLocale } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import { useDetailSource } from "@/components/detail-navigation";
import { Highlight, SearchKindIcon } from "@/components/search-result";
import { PageHead } from "@/components/ui/page-head";
import { Menu } from "@/components/menu";
import { StatusIcon } from "@/components/icons";
import { editedWords } from "@/components/docs-index";
import { persistDraft } from "@/lib/ui/draft-store";
import { useSearchRecents, type RecentItem, type RecentSearch } from "@/lib/search-recents";
import {
  GROUP_LABELS,
  GROUP_ORDER,
  KIND_GROUP,
  kindsForGroup,
  SEARCH_GROUPS,
  type SearchFilters,
  type SearchGroup,
  type SearchSort,
} from "@/lib/search-query";
import { STATUS_META, STATUS_ORDER, type Status } from "@/lib/constants";
import { timeAgo } from "@/lib/format";
import type { SearchHit, SearchResult } from "@/lib/search";

export type SearchProjectOption = { id: string; name: string; key: string };
export type SearchMemberOption = { id: string; displayName: string; username: string };

const PAGE_SIZE = 20;
const MAIN_TABS: SearchGroup[] = ["all", "task", "doc", "comment", "project"];
const DATE_PRESETS = ["1d", "7d", "30d", "90d"] as const;

function presetDate(preset: string): string | undefined {
  const days = preset === "1d" ? 1 : preset === "7d" ? 7 : preset === "30d" ? 30 : preset === "90d" ? 90 : 0;
  if (!days) return undefined;
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

function presetLabel(t: ReturnType<typeof useT>, preset: string): string {
  if (preset === "1d") return t("Past 24 hours");
  if (preset === "7d") return t("Past 7 days");
  if (preset === "30d") return t("Past 30 days");
  return t("Past 90 days");
}

export type SearchInitial = {
  query: string;
  kind: SearchGroup;
  sort: SearchSort;
  project: string;
  assignee: string;
  status: Status | "";
  created: string;
  updated: string;
  page: number;
};

export function SearchPageView({
  workspaceId,
  projects,
  members,
  initial,
}: {
  workspaceId: string;
  projects: SearchProjectOption[];
  members: SearchMemberOption[];
  initial: SearchInitial;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { scope, openIssue, openPage } = useUI();
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState(initial.query);
  const [kind, setKind] = useState<SearchGroup>(initial.kind);
  const [sort, setSort] = useState<SearchSort>(initial.sort);
  const [project, setProject] = useState(initial.project);
  const [assignee, setAssignee] = useState(initial.assignee);
  const [status, setStatus] = useState<Status | "">(initial.status);
  const [created, setCreated] = useState(initial.created);
  const [updated, setUpdated] = useState(initial.updated);
  const [page, setPage] = useState(initial.page);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ key: string; result: SearchResult } | null>(null);
  // A result from an older query/filter/page can never be a detail navigation source,
  // including during the debounce before its replacement fetch starts.
  const requestKey = JSON.stringify([workspaceId, query.trim(), kind, sort, project, assignee, status, created, updated, page, attempt]);
  const result = response?.key === requestKey ? response.result : null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { searches, items, rememberSearch, rememberItem, clearSearches, clearItems } =
    useSearchRecents(scope);

  // Keep the URL shareable without adding history entries for every keystroke.
  useEffect(() => {
    const url = new URL(window.location.href);
    const set = (key: string, value: string) => {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    };
    set("q", query.trim());
    set("kind", kind === "all" ? "" : kind);
    set("sort", sort === "relevance" ? "" : sort);
    set("project", project);
    set("assignee", assignee);
    set("status", status);
    set("created", created);
    set("updated", updated);
    set("page", page > 1 ? String(page) : "");
    window.history.replaceState(null, "", url);
  }, [query, kind, sort, project, assignee, status, created, updated, page]);

  const filters = useMemo<SearchFilters>(
    () => ({
      projectId: project || undefined,
      assignee: assignee || undefined,
      status: status || undefined,
      createdFrom: presetDate(created),
      updatedFrom: presetDate(updated),
    }),
    [project, assignee, status, created, updated]
  );

  const hasSearch = Boolean(query.trim() || assignee || status);
  useEffect(() => {
    const text = query.trim();
    if (!hasSearch) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      const search = new URLSearchParams();
      search.set("q", text);
      if (kind !== "all") search.set("kind", kind);
      if (sort !== "relevance") search.set("sort", sort);
      if (filters.projectId) search.set("project", filters.projectId);
      if (filters.assignee) search.set("assignee", filters.assignee);
      if (filters.status) search.set("status", filters.status);
      if (filters.createdFrom) search.set("createdFrom", filters.createdFrom);
      if (filters.updatedFrom) search.set("updatedFrom", filters.updatedFrom);
      search.set("limit", String(PAGE_SIZE));
      search.set("offset", String((page - 1) * PAGE_SIZE));
      search.set("counts", "1");
      try {
        const response = await fetch(
          `/api/internal/${workspaceId}/search?${search.toString()}`,
          { signal: controller.signal }
        );
        const data: unknown = await response.json();
        if (!response.ok) {
          const message =
            data && typeof data === "object" && "error" in data
              ? String((data as { error: unknown }).error)
              : t("Search failed. Retry.");
          throw new Error(message);
        }
        if (!data || typeof data !== "object" || !Array.isArray((data as SearchResult).hits)) {
          throw new Error(t("Unexpected response. Retry."));
        }
        if (controller.signal.aborted) return;
        setResponse({ key: requestKey, result: data as SearchResult });
        setError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : t("Search failed. Retry."));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [workspaceId, query, kind, sort, filters, page, requestKey, hasSearch, t]);

  const commit = useCallback(() => {
    rememberSearch(query, kind);
  }, [rememberSearch, query, kind]);

  const changeQuery = (value: string) => {
    setQuery(value);
    setPage(1);
  };
  const change = (apply: () => void) => {
    apply();
    setPage(1);
  };

  const openHit = useCallback(
    (hit: SearchHit | RecentItem) => {
      rememberItem(hit as SearchHit);
      rememberSearch(query, kind);
      if (hit.target === "issue" || hit.kind === "task_comment") {
        openIssue(hit.openId, hit.kind === "task_comment" ? hit.id : undefined);
        return;
      }
      if (hit.target === "page") {
        openPage(hit.openId, hit.kind === "doc_comment" ? hit.id : undefined);
        return;
      }
      if (hit.href) {
        router.push(hit.href);
        return;
      }
      if (hit.target === "thread") router.push(`/${workspaceId}/agent?thread=${hit.openId}`);
    },
    [kind, openIssue, openPage, query, rememberItem, rememberSearch, router, workspaceId]
  );

  const groupCount = (group: SearchGroup): number =>
    kindsForGroup(group).reduce((sum, entry) => sum + (result?.counts[entry] ?? 0), 0);
  const total = result?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const grouped = useMemo(() => {
    if (!result) return [];
    return GROUP_ORDER.map((group) => ({
      group,
      hits: result.hits.filter((hit) => kindsForGroup(group).includes(hit.kind)),
    })).filter((entry) => entry.hits.length > 0);
  }, [result]);

  const taskSourceIds = grouped.find((entry) => entry.group === "task")?.hits.map((hit) => hit.openId) ?? [];
  useDetailSource("task", taskSourceIds, [t("Search")]);

  const [cursor, setCursor] = useState(0);
  const flat = grouped.flatMap((entry) => entry.hits);
  const active = flat.length ? Math.min(cursor, flat.length - 1) : -1;
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") { event.currentTarget.blur(); return; }
    if (event.key === "Enter") {
      commit();
      if (active >= 0) openHit(flat[active]);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.metaKey || event.ctrlKey || event.altKey || !flat.length) return;
    event.preventDefault();
    setCursor(Math.max(0, Math.min(flat.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))));
  };

  const hasFilters = Boolean(project || assignee || status || created || updated || sort !== "relevance");
  const clearFilters = () => {
    setProject("");
    setAssignee("");
    setStatus("");
    setCreated("");
    setUpdated("");
    setSort("relevance");
    setPage(1);
  };
  // design-final p10/01: All, Tasks, Documents, Comments, Projects; 3.0's other kinds join when they have hits.
  const tabs = SEARCH_GROUPS.filter((group) => MAIN_TABS.includes(group) || (result ? groupCount(group) > 0 : false));
  const counted = Boolean(result && total > 0);
  const askAgent = () => {
    persistDraft(scope, "agent-new", "new", t("Look across files for “{query}” and tell me where it comes up.", { query: query.trim() }));
    router.push(`/${workspaceId}/agent`);
  };

  return (
    <div data-testid="search-page" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHead title={t("Search")} />
      <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[808px] px-6 pb-10 pt-6">
        <div className="group/search relative">
          <Search size={16} aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted" />
          <input
            ref={inputRef}
            data-testid="search-input"
            type="search"
            autoFocus
            value={query}
            onChange={(event) => { changeQuery(event.target.value); setCursor(0); }}
            onKeyDown={onSearchKeyDown}
            onBlur={() => {
              if (query.trim()) commit();
            }}
            aria-label={t("Search everything")}
            placeholder={t("Search tasks, documents, comments and projects…")}
            className="h-[45px] w-full rounded-[10px] border border-border-strong bg-bg pl-[42px] pr-28 text-lead text-text outline-none transition-colors placeholder:text-faint focus:border-border-strong focus-visible:outline-none [&::-webkit-search-cancel-button]:appearance-none"
          />
          <span className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1">
            {counted && (
              <span data-testid="search-total" className="text-caption tabular-nums text-faint">
                {t(total === 1 ? "{count} result" : "{count} results", { count: total })}
              </span>
            )}
            {query && !counted && (
              <button type="button" data-testid="search-clear" aria-label={t("Clear search")}
                onClick={() => { changeQuery(""); inputRef.current?.focus(); }}
                className="rounded p-1 text-faint opacity-0 hover:bg-active hover:text-text focus-visible:opacity-100 group-hover/search:opacity-100">
                <X size={14} />
              </button>
            )}
          </span>
          {loading && result && (
            <div data-testid="search-progress" role="status" aria-label={t("Searching…")}
              className="absolute inset-x-3 -bottom-px h-0.5 overflow-hidden rounded bg-elevated">
              <div className="h-full w-1/3 animate-pulse rounded bg-accent/40" />
            </div>
          )}
        </div>

        {hasSearch && (
          <div className="mt-[15px] flex items-center gap-1">
            <div data-testid="search-tabs" role="tablist" aria-label={t("Result kinds")} className="flex min-w-0 flex-wrap items-center gap-0.5">
              {tabs.map((group) => (
                <button
                  key={group}
                  type="button"
                  role="tab"
                  aria-selected={kind === group}
                  data-testid={`search-tab-${group}`}
                  onClick={() => change(() => setKind(group))}
                  className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-small transition-colors ${
                    kind === group ? "bg-active font-medium text-text" : "text-muted hover:text-text"
                  }`}
                >
                  {t(GROUP_LABELS[group])}
                  {counted && <span className="font-normal tabular-nums text-muted">{groupCount(group)}</span>}
                </button>
              ))}
            </div>
            <span className="flex-1" />
            <Menu ariaLabel={t("Filter")} align="right" width={260}
              triggerClassName={`inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-small transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5 ${hasFilters ? "text-text" : "text-muted"}`}
              trigger={<><ListFilter aria-hidden />{t("Filter")}{hasFilters && <span className="size-1.5 rounded-full bg-accent" aria-hidden />}</>}>
              {() => (
                <div data-testid="search-filters" className="flex flex-col gap-2 p-2">
                  {([
                    ["search-filter-project", t("Project"), project, (value: string) => setProject(value), [["", t("All projects")], ...projects.map((entry) => [entry.id, entry.name])]],
                    ["search-filter-assignee", t("Assignee"), assignee, (value: string) => setAssignee(value), [["", t("Anyone")], ["me", t("Assigned to me")], ["none", t("Unassigned")], ...members.map((member) => [member.id, member.displayName])]],
                    ["search-filter-status", t("Status"), status, (value: string) => setStatus(value ? (value as Status) : ""), [["", t("Any status")], ...STATUS_ORDER.map((entry) => [entry, t(STATUS_META[entry].label)])]],
                    ["search-filter-created", t("Created"), created, (value: string) => setCreated(value), [["", t("Created anytime")], ...DATE_PRESETS.map((preset) => [preset, presetLabel(t, preset)])]],
                    ["search-filter-updated", t("Updated"), updated, (value: string) => setUpdated(value), [["", t("Updated anytime")], ...DATE_PRESETS.map((preset) => [preset, presetLabel(t, preset)])]],
                    ["search-sort", t("Sort"), sort, (value: string) => setSort(value as SearchSort), [["relevance", t("Best match")], ["updated", t("Recently updated")], ["created", t("Recently created")]]],
                  ] as [string, string, string, (value: string) => void, string[][]][]).map(([id, label, value, set, options]) => (
                    <label key={id} className="flex items-center gap-2 text-small text-muted">
                      <span className="w-[68px] shrink-0">{label}</span>
                      <select data-testid={id} aria-label={label} value={value} onChange={(event) => change(() => set(event.target.value))}
                        className="h-[26px] min-w-0 flex-1 rounded-[7px] border border-border bg-bg px-2 text-small text-text">
                        {options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}
                      </select>
                    </label>
                  ))}
                  {(assignee || status) && <p className="text-caption text-faint">{t("Assignee and status apply to tasks.")}</p>}
                  {hasFilters && (
                    <button type="button" data-testid="search-filters-clear" onClick={clearFilters}
                      className="self-end rounded-md px-2 py-1 text-small text-muted hover:bg-active hover:text-text">{t("Clear filters")}</button>
                  )}
                </div>
              )}
            </Menu>
          </div>
        )}

        <div className="mt-5">
          {error && hasSearch && (
            <div data-testid="search-error" role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-body text-text">
              <span>{t(error)}</span>
              <button type="button" data-testid="search-retry" onClick={() => setAttempt((value) => value + 1)}
                className="inline-flex h-[30px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text hover:bg-active">
                {t("Retry")}
              </button>
            </div>
          )}

          {!hasSearch ? (
            <SearchIdle
              searches={searches}
              items={items}
              onSearch={(entry) => {
                changeQuery(entry.text);
                change(() => setKind(entry.group));
              }}
              onOpen={openHit}
              onClearSearches={clearSearches}
              onClearItems={clearItems}
              workspaceId={workspaceId}
            />
          ) : !result && loading ? (
            <SearchSkeleton />
          ) : result && result.hits.length === 0 && !loading ? (
            <div data-testid="search-empty" className="mx-auto mt-[109px] flex max-w-[380px] flex-col items-center text-center">
              <h2 className="text-lead font-semibold text-text">{t("No matches")}</h2>
              <p className="mt-2 text-body leading-[1.6] text-muted">
                {query.trim()
                  ? t("Nothing in tasks, documents or comments matches “{query}”. Try fewer words, or ask My agent to look across files.", { query: query.trim() })
                  : t("No tasks match this filter")}
              </p>
              <span className="mt-3 flex items-center gap-1">
                {query.trim() && (
                  <button type="button" data-testid="search-ask-agent" onClick={askAgent}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-small text-muted transition-colors hover:bg-active hover:text-text">
                    <Bot size={14} aria-hidden />{t("Ask My agent")}
                  </button>
                )}
                {hasFilters && (
                  <button type="button" onClick={clearFilters}
                    className="inline-flex h-7 items-center rounded-md px-2 text-small text-muted transition-colors hover:bg-active hover:text-text">
                    {t("Clear filters")}
                  </button>
                )}
              </span>
            </div>
          ) : result && result.hits.length > 0 ? (
            <div data-testid="search-results" aria-busy={loading} className={loading ? "opacity-70" : ""}>
              {grouped.map(({ group, hits }, groupIndex) => {
                const count = groupCount(group);
                const first = grouped.slice(0, groupIndex).reduce((sum, entry) => sum + entry.hits.length, 0);
                return (
                  <section key={group} data-testid={`search-group-${group}`} className="mb-[18px]">
                    <h2 className="mb-1.5 flex items-baseline gap-2 text-small font-normal text-muted">
                      {t(GROUP_LABELS[group])}
                      {count > hits.length && <span className="tabular-nums text-faint">{t("{count} total", { count })}</span>}
                    </h2>
                    <div>
                      {hits.map((hit, hitIndex) => {
                        const index = first + hitIndex;
                        return (
                          <button
                            key={`${hit.kind}:${hit.id}`}
                            type="button"
                            data-testid={`search-result-${hit.kind}-${hit.id}`}
                            data-search-row
                            data-search-kind={hit.kind}
                            data-active={index === active || undefined}
                            onClick={() => openHit(hit)}
                            onMouseEnter={() => setCursor(index)}
                            className={`-mx-3 flex w-[calc(100%+24px)] items-start gap-2.5 rounded-lg px-3 text-left text-body transition-colors ${hit.snippet && hit.kind !== "task" ? "py-2.5" : "py-[10.5px]"} ${index === active ? "bg-active" : ""}`}
                          >
                            <SearchRow hit={hit} query={query} locale={locale} />
                          </button>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
              {pages > 1 && (
                <div data-testid="search-pagination" className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-small">
                  <span className="tabular-nums text-faint">{t("Page {page} of {pages}", { page, pages })}</span>
                  <span className="flex gap-2">
                    <button type="button" data-testid="search-prev" disabled={page <= 1 || loading}
                      onClick={() => setPage((value) => Math.max(1, value - 1))}
                      className="inline-flex h-[30px] items-center justify-center rounded-lg border border-border bg-bg px-2.5 text-small text-text hover:bg-active disabled:opacity-40">
                      {t("Previous page")}
                    </button>
                    <button type="button" data-testid="search-next" disabled={page >= pages || loading}
                      onClick={() => setPage((value) => Math.min(pages, value + 1))}
                      className="inline-flex h-[30px] items-center justify-center rounded-lg border border-border bg-bg px-2.5 text-small text-text hover:bg-active disabled:opacity-40">
                      {t("Next page")}
                    </button>
                  </span>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
      </div>
    </div>
  );
}

/** design-final p10/01: status or kind icon, title with the match in bold, then where and when on the right. */
function SearchRow({ hit, query, locale }: { hit: SearchHit; query: string; locale: string }) {
  const t = useT();
  const comment = hit.kind === "task_comment" || hit.kind === "doc_comment";
  const where = comment ? null : hit.kind === "doc" ? hit.context ?? t("Workspace") : hit.context;
  const meta = [where, editedWords(hit.updatedAt, locale, t)].filter(Boolean).join(" · ");
  const status = hit.kind === "task" && hit.status && hit.status in STATUS_META ? (hit.status as Status) : null;
  const title = comment
    ? t("{name} on {target}", { name: hit.byline ?? t("Someone"), target: hit.ref ?? hit.title })
    : hit.title || t("Untitled");
  return (
    <>
      <span className="grid h-5 w-3.5 shrink-0 place-items-center">
        {status ? <StatusIcon status={status} size={14} /> : <SearchKindIcon kind={hit.kind} size={15} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-text">{comment ? title : <Highlight text={title} query={query} />}</span>
          {hit.kind === "task" && hit.ref && <span className="shrink-0 font-mono text-meta tabular-nums text-faint">{hit.ref}</span>}
        </span>
        {hit.snippet && hit.kind !== "task" && (
          <span className="mt-0.5 block truncate text-small text-muted"><Highlight text={hit.snippet} query={query} /></span>
        )}
      </span>
      <span suppressHydrationWarning className="shrink-0 pt-px text-small tabular-nums text-faint">{meta}</span>
    </>
  );
}

function SearchIdle({
  searches,
  items,
  onSearch,
  onOpen,
  onClearSearches,
  onClearItems,
  workspaceId,
}: {
  searches: RecentSearch[];
  items: RecentItem[];
  onSearch: (entry: RecentSearch) => void;
  onOpen: (hit: RecentItem) => void;
  onClearSearches: () => void;
  onClearItems: () => void;
  workspaceId: string;
}) {
  const t = useT();
  const locale = useLocale();
  return (
    <div data-testid="search-idle" className={`${NARROW_PAGE} max-w-[720px] !px-0`}>
      <section data-testid="search-recent-searches" className={SEC}>
        <h2 className={SEC_TITLE}>{t("Recent searches")}</h2>
        {searches.length === 0 ? (
          <p className={LINE_SUB}>{t("No recent searches yet.")}</p>
        ) : (
          <div className={BOX}>
            {searches.map((entry, index) => (
              <button
                key={`${entry.text}:${entry.group}:${entry.at}`}
                type="button"
                data-testid={`search-recent-query-${index}`}
                onClick={() => onSearch(entry)}
                className={`${LINE} w-full text-left`}
              >
                <History size={14} className="shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{entry.text}</span>
                {entry.group !== "all" && <span className={`shrink-0 ${LINE_SUB}`}>{t(GROUP_LABELS[entry.group])}</span>}
              </button>
            ))}
            <div className="flex min-h-11 items-center justify-end px-5 py-2">
              <button type="button" onClick={onClearSearches} className={BTN_GHOST}>{t("Clear")}</button>
            </div>
          </div>
        )}
      </section>
      <section data-testid="search-recent-items" className={SEC}>
        <h2 className={SEC_TITLE}>{t("Recent items")}</h2>
        {items.length === 0 ? (
          <p className={LINE_SUB}>{t("Open a result and it will show up here.")}</p>
        ) : (
          <div className={BOX}>
            {items.map((item, index) => (
              <button
                key={`${item.kind}:${item.id}`}
                type="button"
                data-testid={`search-recent-item-${index}`}
                onClick={() => onOpen(item)}
                className={`${LINE} w-full text-left`}
              >
                <SearchKindIcon kind={item.kind} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.title || t("Untitled")}</span>
                  <span className={`mt-0.5 block truncate ${LINE_SUB}`}>
                    {item.ref || item.context || t(GROUP_LABELS[KIND_GROUP[item.kind]])}
                  </span>
                </span>
                <span suppressHydrationWarning className={`shrink-0 tabular-nums ${LINE_SUB}`}>{timeAgo(item.at, locale)}</span>
              </button>
            ))}
            <div className="flex min-h-11 items-center justify-end px-5 py-2">
              <button type="button" onClick={onClearItems} className={BTN_GHOST}>{t("Clear")}</button>
            </div>
          </div>
        )}
      </section>
      <section data-testid="search-suggestions" className={SEC}>
        <h2 className={SEC_TITLE}>{t("Suggestions")}</h2>
        <div className={BOX}>
          {[
            { id: "my-tasks", label: t("Tasks assigned to me"), href: `/${workspaceId}?assignee=me`, Icon: User },
            { id: "documents", label: t("Browse documents"), href: `/${workspaceId}/docs`, Icon: FileText },
            { id: "people", label: t("Find a person"), href: `/${workspaceId}/settings#members`, Icon: Users },
          ].map(({ id, label, href, Icon }) => (
            <Link key={id} href={href} data-testid={`search-suggestion-${id}`} className={`${LINE} text-text`}>
              <Icon size={14} className="shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{label}</span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

function SearchSkeleton() {
  return (
    <div data-testid="search-loading" aria-busy="true" className="space-y-1.5 py-4">
      {[0, 1, 2, 3, 4].map((index) => (
        <div
          key={index}
          className="animate-pulse rounded-md border border-border/60 px-3 py-2.5"
        >
          <div className="h-3 w-1/3 rounded bg-elevated" />
          <div className="mt-2 h-2.5 w-2/3 rounded bg-elevated" />
        </div>
      ))}
    </div>
  );
}
