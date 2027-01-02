"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { Command } from "cmdk";
import { useUI } from "@/components/ui-context";
import { FilePlus2, Inbox, Plus, Search, Settings, SquarePen } from "lucide-react";
import { ProjectIcon, StatusIcon, STATUS_META } from "@/components/icons";
import { useCreateDocument } from "@/components/new-page-menu";
import { updateIssueAction } from "@/app/actions";
import { STATUS_ORDER, type Status } from "@/lib/constants";
import type { SearchHit } from "@/lib/search";
import { useT } from "@/components/i18n-context";
import { SearchHitLabel, SearchKindIcon } from "@/components/search-result";
import { useSearchRecents, type RecentItem } from "@/lib/search-recents";
import {
  GROUP_LABELS,
  GROUP_ORDER,
  KIND_GROUP,
  kindsForGroup,
  parseSearchInput,
  removeSearchToken,
} from "@/lib/search-query";

const PER_KIND = 4;
const KBD = "inline-grid h-[18px] min-w-[18px] place-items-center rounded border border-border bg-bg px-1 font-mono text-caption leading-none tabular-nums text-faint";

/** Keys drawn as small caps on the right of a row ("⌘ J", "G I"). */
function Keys({ keys }: { keys: string[] }) {
  return <span className="ml-auto flex shrink-0 items-center gap-1">{keys.map((key) => <kbd key={key} className={KBD}>{key}</kbd>)}</span>;
}

/** A recent item's icon: a task's status, a project's mark, or the kind's icon. */
function RecentIcon({ item }: { item: RecentItem }) {
  if (item.kind === "task" && item.status && item.status in STATUS_META) return <StatusIcon status={item.status as Status} size={14} />;
  if (item.kind === "project") return <ProjectIcon color="var(--color-muted)" size={15} />;
  return <SearchKindIcon kind={item.kind} size={15} />;
}

export function CommandPalette({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const { paletteOpen, setPaletteOpen } = useUI();
  return (
    <Dialog.Root open={paletteOpen} onOpenChange={setPaletteOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-[var(--color-scrim)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => e.stopPropagation()}
          className="fixed left-1/2 top-[min(110px,14dvh)] z-[70] w-[640px] max-w-[94vw] -translate-x-1/2 outline-none"
        >
          <Dialog.Title className="sr-only">{t("Open something")}</Dialog.Title>
          {/* Mounted fresh on every open, so the query and any old results start clean. */}
          <PaletteInner workspaceId={workspaceId} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PaletteInner({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const { setPaletteOpen, openIssue, openPage, focused, setComposerOpen, scope } = useUI();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [commandError, setCommandError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ key: string; hits: SearchHit[]; error?: string } | null>(null);
  const { items, rememberSearch, rememberItem, clearItems } = useSearchRecents(scope);
  const { create: createDocument } = useCreateDocument({ workspaceId });

  const parsed = parseSearchInput(query);
  const content = parsed.text;
  const hasSearch = Boolean(content || parsed.filters.assignee || parsed.filters.status);
  const searchKey = JSON.stringify([workspaceId, content, parsed.group, parsed.filters.assignee, parsed.filters.status, attempt]);
  const currentResult = response?.key === searchKey ? response : null;
  const loading = hasSearch && !currentResult;
  const error = currentResult?.error ?? commandError;
  const results = currentResult?.hits ?? [];

  useEffect(() => {
    if (!hasSearch) return;
    const controller = new AbortController();
    let current = true;
    const timer = setTimeout(async () => {
      setCommandError(null);
      const params = new URLSearchParams();
      params.set("q", content);
      if (parsed.group !== "all") params.set("kind", parsed.group);
      if (parsed.filters.assignee) params.set("assignee", parsed.filters.assignee);
      if (parsed.filters.status) params.set("status", parsed.filters.status);
      params.set("per", String(PER_KIND));
      params.set("counts", "0");
      try {
        const response = await fetch(
          `/api/internal/${workspaceId}/search?${params.toString()}`,
          { signal: controller.signal }
        );
        const data: unknown = await response.json();
        if (!response.ok) throw new Error(t("Search failed. Retry."));
        if (!data || typeof data !== "object" || !Array.isArray((data as { hits: unknown }).hits)) {
          throw new Error(t("Unexpected response. Retry."));
        }
        if (current) setResponse({ key: searchKey, hits: (data as { hits: SearchHit[] }).hits });
      } catch (err) {
        if (current) {
          setResponse({ key: searchKey, hits: [], error: err instanceof Error ? err.message : t("Search failed. Retry.") });
        }
      }
    }, 150);
    return () => {
      current = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [content, parsed.group, parsed.filters.assignee, parsed.filters.status, workspaceId, hasSearch, searchKey, t]);

  const close = () => setPaletteOpen(false);

  const openHit = (hit: SearchHit | RecentItem) => {
    rememberItem(hit as SearchHit);
    if (content) rememberSearch(content, parsed.group);
    if (hit.target === "issue" && hit.kind !== "task_comment") openIssue(hit.openId);
    else if (hit.target === "issue") openIssue(hit.openId, hit.id);
    else if (hit.target === "page" && hit.kind !== "doc_comment") openPage(hit.openId);
    else if (hit.target === "page") openPage(hit.openId, hit.id);
    else if (hit.href) router.push(hit.href);
    else if (hit.target === "thread") router.push(`/${workspaceId}/agent?thread=${hit.openId}`);
    close();
  };

  /** Cmd/Ctrl Enter: the shell opens a Cmd-clicked workspace link in a new tab (workspace-shell.tsx). */
  const openInNewTab = (hit: SearchHit | RecentItem) => {
    const href = hit.target === "issue" ? `/${workspaceId}?issue=${hit.openId}`
      : hit.target === "page" ? `/${workspaceId}/docs/${hit.openId}`
        : hit.target === "thread" ? `/${workspaceId}/agent?thread=${hit.openId}` : hit.href;
    if (!href) return openHit(hit);
    rememberItem(hit as SearchHit);
    close();
    const link = document.createElement("a");
    link.href = href;
    document.body.appendChild(link);
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, button: 0 }));
    link.remove();
  };
  const byKey = new Map<string, SearchHit | RecentItem>();

  // design-final p10/03 "Actions"; the keys are the shortcuts that work anywhere.
  const go = (path: string) => { router.push(`/${workspaceId}${path}`); close(); };
  const actions = [
    { id: "new-task", label: t("New task"), icon: <Plus size={15} />, keys: ["C"], run: () => { setComposerOpen(true); close(); } },
    { id: "new-chat", label: t("New chat with My agent"), icon: <SquarePen size={15} />, keys: ["⌘", "J"], run: () => go("/agent") },
    { id: "new-document", label: t("New document"), icon: <FilePlus2 size={15} />, keys: [], run: () => { void createDocument(); close(); } },
    { id: "inbox", label: t("Go to Inbox"), icon: <Inbox size={15} />, keys: ["G", "I"], run: () => go("/notifications") },
    { id: "settings", label: t("Settings"), icon: <Settings size={15} />, keys: ["⌘", ","], run: () => go("/settings") },
  ].filter((action) => !content || action.label.toLowerCase().includes(content.toLowerCase()));

  const searchAll = () => {
    const params = new URLSearchParams();
    if (content) params.set("q", content);
    if (parsed.group !== "all") params.set("kind", parsed.group);
    if (parsed.filters.assignee) params.set("assignee", parsed.filters.assignee);
    if (parsed.filters.status) params.set("status", parsed.filters.status);
    rememberSearch(content, parsed.group);
    close();
    router.push(`/${workspaceId}/search${params.toString() ? `?${params.toString()}` : ""}`);
  };

  const removeScope = () => {
    setQuery(query.replace(/^[ipudaf](?::\s*|\s+)/i, ""));
    inputRef.current?.focus();
  };

  const activeFilters: string[] = [];
  for (const token of query.split(/\s+/)) {
    const value = /^@([a-z_]+)$/i.exec(token)?.[1].toLowerCase();
    if (!value) continue;
    if (value === "me" || value === "none" || value === "unassigned" || STATUS_ORDER.includes(value as never)) {
      activeFilters.push(token);
    }
  }

  const ordered = GROUP_ORDER.flatMap((group) =>
    results.filter((hit) => kindsForGroup(group).includes(hit.kind))
  );

  return (
        <Command
          loop
          shouldFilter={false}
          data-testid="command-palette"
          className="cmdk-palette overflow-hidden rounded-[14px] bg-overlay shadow-[var(--shadow-dialog)]"
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            const key = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]')?.dataset.hitKey;
            const hit = key ? byKey.get(key) : undefined;
            if (!hit) return;
            event.preventDefault();
            openInNewTab(hit);
          }}
        >
          <div className="relative border-b border-border-soft">
            <Search
              size={16}
              aria-hidden
              className="pointer-events-none absolute left-4 top-[26px] -translate-y-1/2 text-muted"
            />
            <kbd className={`${KBD} absolute right-5 top-[26px] -translate-y-1/2`}>Esc</kbd>
            <Command.Input
              ref={inputRef}
              data-testid="palette-input"
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder={t("Open something…")}
              className="!pl-11 !pr-14 outline-none"
              // The global :focus-visible ring is unlayered, so a utility class cannot remove
              // it; the palette already marks focus by opening itself, so the input stays flat.
              style={{ outline: "none" }}
            />
            {(parsed.prefix || activeFilters.length > 0) && (
              <div
                data-testid="palette-active-filters"
                className="flex flex-wrap items-center gap-1 border-t border-border px-3 py-1.5"
              >
                {parsed.prefix && (
                  <button
                    type="button"
                    data-testid="palette-scope"
                    onClick={removeScope}
                    className="rounded-lg bg-elevated px-2 py-0.5 text-caption text-text"
                  >
                    {t(GROUP_LABELS[parsed.group])} ×
                  </button>
                )}
                {activeFilters.map((token) => (
                  <button
                    key={token}
                    type="button"
                    data-testid={`palette-filter-${token.slice(1).toLowerCase()}`}
                    onClick={() => {
                      setQuery(removeSearchToken(query, token));
                      inputRef.current?.focus();
                    }}
                    className="rounded-lg bg-elevated px-2 py-0.5 font-mono text-caption text-text"
                  >
                    {token} ×
                  </button>
                ))}
                {loading && (
                  <span data-testid="palette-loading" className="ml-auto text-caption text-faint">
                    {t("Searching…")}
                  </span>
                )}
              </div>
            )}
          </div>
          <Command.List className="max-h-[420px] overflow-y-auto overscroll-contain px-1.5 pb-1.5">
            {error && hasSearch ? (
              <Command.Item
                value="search error retry"
                data-testid="palette-error"
                onSelect={() => setAttempt((value) => value + 1)}
                className="!text-danger"
              >
                {t(error)} · {t("Retry")}
              </Command.Item>
            ) : null}

            {!hasSearch && items.length > 0 && (
              <Command.Group heading={
                <div data-testid="palette-recent-items-heading" className="group/recent-heading flex min-h-5 items-center justify-between gap-2">
                  <span>{t("Recent")}</span>
                  <button type="button" data-testid="palette-clear-items" aria-label={t("Clear recent items")}
                    onClick={() => { clearItems(); inputRef.current?.focus({ preventScroll: true }); }}
                    className="pointer-events-none h-5 shrink-0 rounded px-1.5 text-caption text-muted opacity-0 hover:bg-active hover:text-text focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/recent-heading:pointer-events-auto group-hover/recent-heading:opacity-100">
                    {t("Clear")}
                  </button>
                </div>
              }>
                {items.slice(0, 3).map((item, index) => {
                  byKey.set(`recent:${item.kind}:${item.id}`, item);
                  return (
                    <Command.Item
                      key={`${item.kind}:${item.id}`}
                      value={`recent item ${item.kind} ${item.id}`}
                      keywords={[item.title]}
                      data-testid={`palette-recent-item-${index}`}
                      data-hit-key={`recent:${item.kind}:${item.id}`}
                      onSelect={() => openHit(item)}
                      className="group/row"
                    >
                      <span className="grid w-4 shrink-0 place-items-center"><RecentIcon item={item} /></span>
                      <span className="min-w-0 truncate">{item.title || t("Untitled")}</span>
                      {item.kind === "task" && item.ref && <span className="shrink-0 font-mono text-small tabular-nums text-faint">{item.ref}</span>}
                      <kbd className="ml-auto hidden h-[18px] min-w-[18px] place-items-center rounded border border-border bg-bg px-1 font-mono text-caption leading-none tabular-nums text-faint group-data-[selected=true]/row:inline-grid">↵</kbd>
                    </Command.Item>
                  );
                })}
              </Command.Group>
            )}

            {hasSearch && !error ? (
              <>
                {loading && results.length === 0 && (
                  <div data-testid="palette-results-loading" className="px-3 py-4 text-center text-body text-faint">
                    {t("Searching…")}
                  </div>
                )}
                {!loading && results.length === 0 && (
                  <Command.Item
                    value="no results open full search"
                    data-testid="palette-empty"
                    onSelect={searchAll}
                  >
                    <Search size={13} className="shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 truncate">
                      {content ? t("No results for “{query}”", { query: content }) : t("No tasks match this filter")}
                    </span>
                    <span className="shrink-0 text-caption text-faint">
                      {t("Search all results")}
                    </span>
                  </Command.Item>
                )}
                {ordered.length > 0 && (
                  <Command.Group heading={t("Search results")}>
                    {ordered.map((hit) => (byKey.set(`hit:${hit.kind}:${hit.id}`, hit),
                      <Command.Item
                        key={`${hit.kind}:${hit.id}`}
                        value={`${hit.kind} ${hit.id}`}
                        keywords={[content]}
                        data-testid={`palette-result-${hit.kind}-${hit.id}`}
                        data-hit-key={`hit:${hit.kind}:${hit.id}`}
                        onSelect={() => openHit(hit)}
                      >
                        <SearchHitLabel
                          hit={hit}
                          query={content}
                          showKind={false}
                          trailing={
                            <span className="shrink-0 text-caption text-faint">
                              {t(GROUP_LABELS[KIND_GROUP[hit.kind]])}
                            </span>
                          }
                        />
                      </Command.Item>
                    ))}
                    <Command.Item
                      value="search all results"
                      data-testid="palette-see-all"
                      onSelect={searchAll}
                    >
                      <Search size={13} className="shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate">
                        {content ? t("Search all results for “{query}”", { query: content }) : t("Search all results")}
                      </span>
                    </Command.Item>
                  </Command.Group>
                )}
              </>
            ) : null}

            {actions.length > 0 && (
              <Command.Group heading={t("Actions")}>
                {actions.map((action) => (
                  <Command.Item key={action.id} value={`action ${action.id}`} data-testid={`palette-action-${action.id}`} onSelect={action.run}>
                    <span className="grid w-4 shrink-0 place-items-center text-muted">{action.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{action.label}</span>
                    {action.keys.length > 0 && <Keys keys={action.keys} />}
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {content && (
            <>
            {focused && (
            <Command.Group heading={t("Commands")}>
              {focused &&
                STATUS_ORDER.map((status) => (
                  <Command.Item
                    key={status}
                    value={`move ${focused.ref} ${t(STATUS_META[status].label)}`}
                    data-testid={`palette-command-move-${status}`}
                    onSelect={() => {
                      void updateIssueAction(workspaceId, focused.id, { status }).then((result) => {
                        if (result.ok) {
                          close();
                          router.refresh();
                        } else setCommandError(result.error);
                      });
                    }}
                  >
                    <StatusIcon status={status} size={13} />
                    {t("Move {ref} to {status}", {
                      ref: focused.ref,
                      status: t(STATUS_META[status].label),
                    })}
                  </Command.Item>
                ))}
              {focused && (
                <Command.Item
                  value="copy identifier"
                  data-testid="palette-command-copy-identifier"
                  onSelect={() => {
                    void navigator.clipboard.writeText(focused.ref);
                    close();
                  }}
                >
                  {t("Copy identifier ({ref})", { ref: focused.ref })}
                </Command.Item>
              )}
            </Command.Group>
            )}

            <Command.Group heading={t("Navigation")}>
              <Command.Item
                value="all issues"
                data-testid="palette-command-all-tasks"
                onSelect={() => {
                  router.push(`/${workspaceId}`);
                  close();
                }}
              >
                {t("Go to All Tasks")}
              </Command.Item>
              <Command.Item
                value="my issues"
                data-testid="palette-command-my-tasks"
                onSelect={() => {
                  router.push(`/${workspaceId}?assignee=me`);
                  close();
                }}
              >
                {t("Go to My Tasks")}
              </Command.Item>
              <Command.Item
                value="notifications inbox"
                data-testid="palette-command-inbox"
                onSelect={() => {
                  router.push(`/${workspaceId}/notifications`);
                  close();
                }}
              >
                {t("Go to Inbox")}
              </Command.Item>
              <Command.Item
                value="labels"
                data-testid="palette-command-labels"
                onSelect={() => {
                  router.push(`/${workspaceId}/settings#labels`);
                  close();
                }}
              >
                {t("Go to Labels")}
              </Command.Item>
              <Command.Item
                value="settings api keys agent members projects"
                data-testid="palette-command-settings"
                onSelect={() => {
                  router.push(`/${workspaceId}/settings`);
                  close();
                }}
              >
                {t("Go to Settings")}
              </Command.Item>
            </Command.Group>
            </>
            )}
          </Command.List>
          <div className="flex h-[33px] items-center gap-3.5 border-t border-border bg-surface px-4 text-caption text-muted">
            <span className="flex items-center gap-1"><kbd className={KBD}>↑</kbd><kbd className={KBD}>↓</kbd>{t("Move")}</span>
            <span className="flex items-center gap-1"><kbd className={KBD}>↵</kbd>{t("Open")}</span>
            <span className="flex items-center gap-1"><kbd className={KBD}>⌘</kbd><kbd className={KBD}>↵</kbd>{t("Open in new tab")}</span>
          </div>
        </Command>
  );
}
