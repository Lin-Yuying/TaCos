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
import { BOX, BTN_GHOST, LINE, LINE_SUB, NARROW_PAGE, PAGE_INSET, SEC, SEC_TITLE } from "@/lib/page-chrome";
import { FileText, History, Search, User, Users, X } from "lucide-react";
import { useT, useLocale } from "@/components/i18n-context";
import { EmptyState } from "@/components/ui/empty-state";
import { useUI } from "@/components/ui-context";
import { useDetailSource } from "@/components/detail-navigation";
import { SearchHitLabel, SearchKindIcon } from "@/components/search-result";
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

  const onSearchKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[data-search-row]")
    );
    if (!rows.length) return;
    const active = document.activeElement as HTMLElement | null;
    const index = active ? rows.indexOf(active) : -1;
    if (event.key === "ArrowDown" && (index < 0 || active === inputRef.current)) {
      event.preventDefault();
      rows[0].focus();
      return;
    }
    if (index < 0) return;
    event.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))].focus();
  };

  const hasFilters = Boolean(project || assignee || status || created || updated);
  const clearFilters = () => {
    setProject("");
    setAssignee("");
    setStatus("");
    setCreated("");
    setUpdated("");
    setPage(1);
  };

  return (
    <div
      data-testid="search-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
      onKeyDown={onSearchKeyDown}
    >
      <div className={`w-full pb-2 pt-3.5 ${PAGE_INSET}`}>
        <h1 className="sr-only">{t("Search")}</h1>
        <div className="relative">
          <Search
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint"
          />
          <input
            ref={inputRef}
            data-testid="search-input"
            type="search"
            autoFocus
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              if (event.key === "Escape") {
                event.currentTarget.blur();
              }
            }}
            onBlur={() => {
              if (query.trim()) commit();
            }}
            aria-label={t("Search everything")}
            placeholder={t("Search tasks, documents, people, labels, files and rules…")}
            className="h-10 w-full rounded-lg border border-border bg-bg pl-9 pr-9 text-body outline-none transition-colors placeholder:text-muted focus:border-border-strong focus-visible:outline-none [&::-webkit-search-cancel-button]:appearance-none"
          />
          {query && (
            <button
              type="button"
              data-testid="search-clear"
              aria-label={t("Clear search")}
              onClick={() => {
                changeQuery("");
                inputRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-faint hover:bg-elevated hover:text-text"
            >
              <X size={14} />
            </button>
          )}
          {loading && result && (
            <div
              data-testid="search-progress"
              role="status"
              aria-label={t("Searching…")}
              className="absolute inset-x-3 -bottom-px h-0.5 overflow-hidden rounded bg-elevated"
            >
              <div className="h-full w-1/3 animate-pulse rounded bg-accent/40" />
            </div>
          )}
        </div>

        {hasSearch && (<>
        <div
          data-testid="search-tabs"
          role="tablist"
          aria-label={t("Result kinds")}
          className="mt-3 flex flex-wrap gap-x-1 border-b border-border pb-0"
        >
          {SEARCH_GROUPS.map((group) => {
            const count = result ? groupCount(group) : null;
            return (
              <button
                key={group}
                type="button"
                role="tab"
                aria-selected={kind === group}
                data-testid={`search-tab-${group}`}
                onClick={() => change(() => setKind(group))}
                className={`shrink-0 border-b-2 px-2.5 pb-2 pt-1 text-small transition-colors ${
                  kind === group
                    ? "border-accent font-medium text-text"
                    : "border-transparent text-muted hover:text-text"
                }`}
              >
                {t(GROUP_LABELS[group])}
                {count !== null && (
                  <span className="ml-1 tabular-nums text-caption text-faint">{count}</span>
                )}
              </button>
            );
          })}
        </div>

        <div
          data-testid="search-filters"
          className="flex flex-wrap items-center gap-1.5 border-b border-border py-2"
        >
          <select
            data-testid="search-filter-project"
            aria-label={t("Project")}
            value={project}
            onChange={(event) => change(() => setProject(event.target.value))}
            className="h-[26px] rounded-[7px] px-2 max-w-[180px] border border-border bg-bg text-small text-muted"
          >
            <option value="">{t("All projects")}</option>
            {projects.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
          <select
            data-testid="search-filter-assignee"
            aria-label={t("Assignee")}
            value={assignee}
            onChange={(event) => change(() => setAssignee(event.target.value))}
            className="h-[26px] rounded-[7px] px-2 max-w-[180px] border border-border bg-bg text-small text-muted"
          >
            <option value="">{t("Anyone")}</option>
            <option value="me">{t("Assigned to me")}</option>
            <option value="none">{t("Unassigned")}</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.displayName}
              </option>
            ))}
          </select>
          <select
            data-testid="search-filter-status"
            aria-label={t("Status")}
            value={status}
            onChange={(event) =>
              change(() => setStatus(event.target.value ? (event.target.value as Status) : ""))
            }
            className="h-[26px] rounded-[7px] px-2 border border-border bg-bg text-small text-muted"
          >
            <option value="">{t("Any status")}</option>
            {STATUS_ORDER.map((entry) => (
              <option key={entry} value={entry}>
                {t(STATUS_META[entry].label)}
              </option>
            ))}
          </select>
          <select
            data-testid="search-filter-created"
            aria-label={t("Created")}
            value={created}
            onChange={(event) => change(() => setCreated(event.target.value))}
            className="h-[26px] rounded-[7px] px-2 border border-border bg-bg text-small text-muted"
          >
            <option value="">{t("Created anytime")}</option>
            {DATE_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {presetLabel(t, preset)}
              </option>
            ))}
          </select>
          <select
            data-testid="search-filter-updated"
            aria-label={t("Updated")}
            value={updated}
            onChange={(event) => change(() => setUpdated(event.target.value))}
            className="h-[26px] rounded-[7px] px-2 border border-border bg-bg text-small text-muted"
          >
            <option value="">{t("Updated anytime")}</option>
            {DATE_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {presetLabel(t, preset)}
              </option>
            ))}
          </select>
          <select
            data-testid="search-sort"
            aria-label={t("Sort")}
            value={sort}
            onChange={(event) =>
              change(() => setSort(event.target.value as SearchSort))
            }
            className="h-[26px] rounded-[7px] px-2 border border-border bg-bg text-small text-muted"
          >
            <option value="relevance">{t("Best match")}</option>
            <option value="updated">{t("Recently updated")}</option>
            <option value="created">{t("Recently created")}</option>
          </select>
          {hasFilters && (
            <button
              type="button"
              data-testid="search-filters-clear"
              onClick={clearFilters}
              className="rounded px-1.5 py-1 text-small text-muted underline-offset-2 hover:text-text hover:underline"
            >
              {t("Clear filters")}
            </button>
          )}
          {(assignee || status) && (
            <span className="text-caption text-faint">{t("Assignee and status apply to tasks.")}</span>
          )}
        </div>
        </>)}

        <div className="mt-3">
          {error && hasSearch && (
            <div
              data-testid="search-error"
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-body text-text"
            >
              <span>{t(error)}</span>
              <button
                type="button"
                data-testid="search-retry"
                onClick={() => setAttempt((value) => value + 1)}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 border border-border bg-bg text-text hover:bg-active"
              >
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
            <div data-testid="search-empty">
              <EmptyState
                icon={<Search size={16} />}
                title={query.trim() ? t("No results for “{query}”", { query: query.trim() }) : t("No tasks match this filter")}
                hint={hasFilters
                  ? t("Clear filters or try a different term.")
                  : t("Try a shorter term, or check the spelling.")}
              />
              {hasFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small mt-3 border border-border bg-bg text-text hover:bg-active"
                >
                  {t("Clear filters")}
                </button>
              )}
            </div>
          ) : result && result.hits.length > 0 ? (
            <div data-testid="search-results" aria-busy={loading} className={loading ? "opacity-70" : ""}>
              <div className="mb-2 flex items-center justify-between gap-2 text-small text-faint">
                <span data-testid="search-total" className="tabular-nums">
                  {t(total === 1 ? "{count} result" : "{count} results", { count: total })}
                </span>
                <span className="tabular-nums">{t("Page {page} of {pages}", { page, pages })}</span>
              </div>
              {grouped.map(({ group, hits }) => {
                const count = groupCount(group);
                return (
                  <section key={group} data-testid={`search-group-${group}`} className="mb-3">
                    <h2 className="mb-1 flex items-baseline gap-2 px-1 text-small font-medium text-muted">
                      {t(GROUP_LABELS[group])}
                      {count > hits.length && (
                        <span className="tabular-nums text-caption text-faint">
                          {t("{count} total", { count })}
                        </span>
                      )}
                    </h2>
                    <div className="space-y-0.5">
                      {hits.map((hit) => (
                        <button
                          key={`${hit.kind}:${hit.id}`}
                          type="button"
                          data-testid={`search-result-${hit.kind}-${hit.id}`}
                          data-search-row
                          data-search-kind={hit.kind}
                          onClick={() => openHit(hit)}
                          className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-body transition-colors hover:bg-elevated/60 focus-visible:bg-elevated/60"
                        >
                          <SearchHitLabel
                            hit={hit}
                            query={query}
                            showKind={false}
                            // Task bylines come from created_by, not the assignee filter.
                            showByline={hit.kind !== "task"}
                            trailing={
                              <span
                                suppressHydrationWarning
                                className="shrink-0 text-caption text-faint"
                              >
                                {timeAgo(hit.updatedAt, locale)}
                              </span>
                            }
                          />
                        </button>
                      ))}
                    </div>
                  </section>
                );
              })}
              <div
                data-testid="search-pagination"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-small"
              >
                <span className="tabular-nums text-faint">{t("Page {page} of {pages}", { page, pages })}</span>
                <span className="flex gap-2">
                  <button
                    type="button"
                    data-testid="search-prev"
                    disabled={page <= 1 || loading}
                    onClick={() => setPage((value) => Math.max(1, value - 1))}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border disabled:opacity-40 bg-bg text-text hover:bg-active"
                  >
                    {t("Previous page")}
                  </button>
                  <button
                    type="button"
                    data-testid="search-next"
                    disabled={page >= pages || loading}
                    onClick={() => setPage((value) => Math.min(pages, value + 1))}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border disabled:opacity-40 bg-bg text-text hover:bg-active"
                  >
                    {t("Next page")}
                  </button>
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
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
                  <span className={`block truncate ${LINE_SUB}`}>
                    {item.ref || item.context || t(GROUP_LABELS[KIND_GROUP[item.kind]])}
                  </span>
                </span>
                <span suppressHydrationWarning className={`shrink-0 ${LINE_SUB}`}>{timeAgo(item.at, locale)}</span>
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
