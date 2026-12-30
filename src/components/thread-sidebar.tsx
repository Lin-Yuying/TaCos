"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  PanelLeftClose,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  X,
} from "lucide-react";
import { ThreadMenu } from "@/components/thread-menu";
import { ProjectIcon } from "@/components/icons";
import { HarnessGlyph } from "@/components/agent-harness-glyph";
import { AgentQuotaStrip } from "@/components/agent-quota-strip";
import { useUI } from "@/components/ui-context";
import { useLocale, useT } from "@/components/i18n-context";
import { useStoredJson } from "@/lib/use-stored-json";
import {
  searchAgentThreadsAction,
  setAgentThreadUnreadAction,
} from "@/app/agent-actions";
import type { AgentHarnessOption } from "@/lib/ai-constants";
import type { AgentThread } from "@/lib/agent-threads";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import type { MyAgentHeader, MyAgentRowState } from "@/lib/org/my-agent";
import { formatPersonalAutomationTitle } from "@/lib/org/personal-automation-text";
import { useMyAgentSettingsHref } from "@/components/my-agent-settings";

const hhmm = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};
const dayKey = (iso: string) => new Date(iso).toDateString();

/**
 * High-density docked conversation list for My agent:
 * - Single-line 52px header with Search, New chat, Settings, and Collapse.
 * - Clickable "By project" / time grouping toggle.
 * - 3-line cards with project icon + status badge (running / review / done / failed),
 *   title, real 1-line last message preview, and monochrome harness glyph.
 * - Collapsible "Older" bucket for threads untouched for 7+ days.
 * - Orca-style real multi-harness quota strip anchored at the bottom.
 */
export function ThreadSidebar({
  workspaceId,
  threads,
  hasMoreThreads = false,
  projects,
  engines = [],
  activeEngine,
  activeId,
  runningThreadId = null,
  variant = "docked",
  onNavigate,
  onCollapse,
  myAgent,
  rowStates,
}: {
  workspaceId: string;
  myAgent: MyAgentHeader;
  rowStates: Record<string, MyAgentRowState>;
  threads: AgentThread[];
  hasMoreThreads?: boolean;
  projects: { id: string; name: string; color?: string; icon?: string | null }[];
  engines?: AgentHarnessOption[];
  activeEngine?: string;
  activeId?: string;
  runningThreadId?: string | null;
  variant?: "docked" | "drawer";
  onNavigate?: () => void;
  onCollapse?: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [olderOpen, setOlderOpen] = useState(false);
  const [moreStates, setMoreStates] = useState<Record<string, MyAgentRowState>>({});
  const states = { ...moreStates, ...rowStates };
  const settingsHref = useMyAgentSettingsHref();
  const t = useT(),
    locale = useLocale() === "zh" ? "zh-CN" : "en-US",
    router = useRouter(),
    { scope, toast } = useUI();
  const [width, setWidth] = useStoredJson(`tacos.agent.sidebar.v3.${scope}`, 256),
    [groupByProject, setGroupByProject] = useStoredJson(`tacos.agent.sidebar.groupByProject.${scope}`, false),
    [query, setQuery] = useState(""),
    [older, setOlder] = useState<AgentThread[]>([]),
    [historyOffset, setHistoryOffset] = useState<number | null>(hasMoreThreads ? 100 : null),
    [result, setResult] = useState<{
      query: string;
      items: AgentThread[];
      nextOffset: number | null;
    } | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState<Record<string, AgentThread | null>>({});
  // eslint-disable-next-line react-hooks/set-state-in-effect -- server updates replace older local edits
  useEffect(() => {
    setChanged((old) => {
      const next = { ...old };
      for (const thread of threads) {
        const local = next[thread.id];
        if (local && (thread.updatedAt > local.updatedAt || JSON.stringify(local) === JSON.stringify(thread))) {
          delete next[thread.id];
        }
      }
      return Object.keys(next).length === Object.keys(old).length ? old : next;
    });
  }, [threads]);
  const sequence = useRef(0),
    running = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    const seq = ++sequence.current;
    if (!query) return;
    const timer = setTimeout(() => {
      void searchAgentThreadsAction(workspaceId, query)
        .then((response) => {
          if (sequence.current !== seq) return;
          if (response.ok) {
            setMoreStates((old) => ({ ...old, ...response.data.rowStates }));
            setResult({
              query,
              items: response.data.threads,
              nextOffset: response.data.nextOffset,
            });
            setError(null);
          } else {
            retry.current = () => setAttempt((old) => old + 1);
            setError(response.error);
          }
        })
        .catch(() => {
          if (sequence.current === seq) {
            retry.current = () => setAttempt((old) => old + 1);
            setError("Could not search conversations. Retry.");
          }
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      sequence.current++;
    };
  }, [workspaceId, query, attempt]);
  async function more() {
    if (running.current) return;
    const offset = query ? result?.nextOffset : historyOffset;
    if (offset === null || offset === undefined) return;
    const seq = sequence.current;
    running.current = true;
    setBusy(true);
    try {
      const response = await searchAgentThreadsAction(workspaceId, query, offset);
      if (seq !== sequence.current) return;
      if (!response.ok) {
        retry.current = () => void more();
        setError(response.error);
        return;
      }
      setMoreStates((old) => ({ ...old, ...response.data.rowStates }));
      if (query) {
        setResult((old) => ({
          query,
          items: [
            ...new Map(
              [...(old?.items ?? []), ...response.data.threads].map((thread) => [thread.id, thread])
            ).values(),
          ],
          nextOffset: response.data.nextOffset,
        }));
      } else {
        setOlder((old) => [...old, ...response.data.threads]);
        setHistoryOffset(response.data.nextOffset);
      }
      setError(null);
    } catch {
      retry.current = () => void more();
      setError("Could not search conversations. Retry.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; thread?: AgentThread | null }>).detail;
      if (!detail?.id) return;
      if ("thread" in detail) {
        setChanged((old) => ({ ...old, [detail.id]: detail.thread ?? null }));
        setResult((old) =>
          old
            ? {
                ...old,
                items: old.items.flatMap((thread) =>
                  thread.id !== detail.id ? [thread] : detail.thread ? [detail.thread] : []
                ),
              }
            : old
        );
      } else {
        setAttempt((old) => old + 1);
      }
    };
    window.addEventListener("tacos:thread-changed", refresh);
    return () => window.removeEventListener("tacos:thread-changed", refresh);
  }, []);

  const all = [
    ...new Map(
      [...older, ...threads, ...Object.values(changed).filter((thread): thread is AgentThread => Boolean(thread))]
        .filter((thread) => changed[thread.id] !== null)
        .map((thread) => [thread.id, thread])
    ).values(),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pinned = all
    .filter((thread) => thread.pinnedAt)
    .sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? ""));

  const now = Date.now();
  const stateOf = (thread: AgentThread): MyAgentRowState => states[thread.id] ?? { kind: "chat" };
  const isLiveChat = (thread: AgentThread) => runningThreadId === thread.id;
  const isWorking = (thread: AgentThread) => {
    const state = stateOf(thread);
    return isLiveChat(thread) || (state.kind === "task" && (state.state === "running" || state.state === "queued"));
  };
  const needsYou = (thread: AgentThread) => {
    const state = stateOf(thread);
    return state.kind === "task" && state.state === "review";
  };

  const timeLabel = (iso: string) => {
    const d = new Date(iso);
    const todayStr = new Date(now).toDateString();
    const yestStr = new Date(now - 86_400_000).toDateString();
    if (d.toDateString() === todayStr) return hhmm(iso);
    if (d.toDateString() === yestStr) return t("Yesterday");
    return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
  };

  const row = (thread: AgentThread) => {
    const state = stateOf(thread);
    const live = isLiveChat(thread);
    const title =
      state.kind === "task"
        ? (thread.title.startsWith(`${state.identifier} `)
            ? thread.title.slice(state.identifier.length + 1)
            : thread.title) || t("New chat")
        : state.kind === "proactive"
          ? formatPersonalAutomationTitle(thread.title, t) || t("New chat")
          : thread.title || t("New chat");

    const hasProject = Boolean(thread.projectName);
    const hasTopMeta = hasProject || state.kind === "proactive" || state.kind === "task" || live;

    let rightBadge: React.ReactNode = <span suppressHydrationWarning>{timeLabel(thread.updatedAt)}</span>;
    if (live) {
      rightBadge = (
        <span className="inline-flex items-center gap-1 font-medium text-text">
          <LoaderCircle size={11} className="shrink-0 animate-spin" aria-hidden />
          {t("Running")}
        </span>
      );
    } else if (state.kind === "task") {
      if (state.state === "running") {
        const mins = Math.max(1, Math.round((now - new Date(state.startedAt).getTime()) / 60_000));
        rightBadge = (
          <span className="inline-flex items-center gap-1 font-medium text-text">
            <LoaderCircle size={11} className="shrink-0 animate-spin text-[#955006]" aria-hidden />
            <span suppressHydrationWarning>{t("{count} min", { count: String(mins) })}</span>
          </span>
        );
      } else if (state.state === "queued") {
        rightBadge = <span className="text-muted">{t("Queued")}</span>;
      } else if (state.state === "review") {
        rightBadge = (
          <span className="inline-flex items-center gap-1 rounded-[5px] bg-[#fdf1e0] px-1.5 py-[1px] text-caption font-medium text-[#955006]">
            <Shield size={10} aria-hidden />
            {t("Needs review")}
          </span>
        );
      } else if (state.state === "failed") {
        rightBadge = <span className="font-medium text-danger">{t("Failed")}</span>;
      } else if (state.state === "cancelled") {
        rightBadge = <span className="text-faint">{t("Stopped")}</span>;
      } else {
        rightBadge = (
          <span className="inline-flex items-center gap-0.5 font-medium text-[#17694a]">
            <Check size={11} aria-hidden />
            {t("Done")}
          </span>
        );
      }
    }

    const previewText =
      state.kind === "proactive"
        ? `${t(state.suggestions === 1 ? "1 suggestion" : "{count} suggestions", { count: String(state.suggestions) })} · ${t("read only")}`
        : state.kind === "task" && state.state === "failed" && state.error
          ? state.error
          : thread.lastPreview || (thread.messageCount === 0 ? t("New chat") : "");

    const engineKey = state.kind === "proactive" ? "proactive" : thread.engine || myAgent.engine;
    const engineTitle =
      state.kind === "proactive"
        ? t("Proactive")
        : t(HARNESS_LABEL[engineKey] ?? engineKey);

    return (
      <ThreadMenu key={thread.id} workspaceId={workspaceId} thread={thread} projects={projects}>
        <Link
          href={`/${workspaceId}/agent?thread=${thread.id}`}
          data-testid="my-agent-row"
          aria-current={thread.id === activeId ? "page" : undefined}
          onClick={() => {
            if (thread.unread) {
              void setAgentThreadUnreadAction(workspaceId, thread.id, false).then((response) => {
                if (!response.ok) toast(t(response.error));
                else {
                  setChanged((old) => ({ ...old, [thread.id]: response.data }));
                  router.refresh();
                }
              });
            }
            onNavigate?.();
          }}
          className={`flex flex-col gap-[3px] rounded-[9px] px-2.5 py-2 outline-none transition-colors focus-visible:ring-1 focus-visible:ring-border-strong ${
            thread.id === activeId ? "bg-active" : "hover:bg-surface"
          }`}
        >
          {hasTopMeta && (
            <span className="flex min-w-0 items-center gap-1.5 text-caption tabular-nums text-faint">
              {hasProject ? (
                <span className="inline-flex min-w-0 max-w-[144px] items-center gap-1 font-medium text-muted">
                  <ProjectIcon color={thread.projectColor} icon={thread.projectIcon} size={12} />
                  <span className="truncate">{thread.projectName}</span>
                </span>
              ) : state.kind === "proactive" ? (
                <span className="inline-flex min-w-0 items-center gap-1 text-faint">
                  <Sparkles size={11} className="shrink-0" aria-hidden />
                  <span className="truncate">{t("Proactive checks")}</span>
                </span>
              ) : state.kind === "task" ? (
                <span className="shrink-0 font-mono text-caption text-faint">{state.identifier}</span>
              ) : (
                <span />
              )}
              <span className="ml-auto shrink-0">{rightBadge}</span>
            </span>
          )}

          <span className="flex min-w-0 items-baseline gap-1.5">
            {thread.unread && (
              <>
                <span className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-accent" aria-hidden />
                <span className="sr-only">{t("Unread")}</span>
              </>
            )}
            <span className="min-w-0 flex-1 truncate text-small font-medium leading-[1.38] text-text">
              {title}
            </span>
            {!hasTopMeta && (
              <span suppressHydrationWarning className="shrink-0 text-caption tabular-nums text-faint">
                {timeLabel(thread.updatedAt)}
              </span>
            )}
          </span>

          <span className="flex min-w-0 items-center gap-1.5 text-meta leading-[1.35] text-faint">
            <span className="min-w-0 flex-1 truncate">
              {previewText || <span suppressHydrationWarning>{hhmm(thread.updatedAt)}</span>}
            </span>
            <span
              title={engineTitle}
              className={`inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-[5px] border border-border-soft text-muted ${
                thread.id === activeId ? "bg-bg" : "bg-surface"
              }`}
            >
              <HarnessGlyph engine={engineKey} size={10} />
            </span>
          </span>
        </Link>
      </ThreadMenu>
    );
  };

  const startedOf = (thread: AgentThread) => {
    const state = stateOf(thread);
    return state.kind === "task" ? `${state.state === "running" ? 0 : 1}${state.startedAt}` : "";
  };
  const working = all
    .filter((thread) => !thread.pinnedAt && isWorking(thread))
    .sort((a, b) => startedOf(a).localeCompare(startedOf(b)));
  const waiting = all.filter((thread) => !thread.pinnedAt && !isWorking(thread) && needsYou(thread));
  const proactiveList = all.filter(
    (thread) => !thread.pinnedAt && !isWorking(thread) && !needsYou(thread) && stateOf(thread).kind === "proactive"
  );

  const sevenDaysAgo = now - 7 * 86_400_000;
  const today = new Date(now).toDateString();
  const yesterday = new Date(now - 86_400_000).toDateString();
  const restThreads = all.filter(
    (thread) => !thread.pinnedAt && !isWorking(thread) && !needsYou(thread) && stateOf(thread).kind !== "proactive"
  );
  const recentRest = restThreads.filter((thread) => new Date(thread.updatedAt).getTime() >= sevenDaysAgo || thread.id === activeId);
  const settledOlder = restThreads.filter((thread) => new Date(thread.updatedAt).getTime() < sevenDaysAgo && thread.id !== activeId);

  const days = new Map<string, AgentThread[]>();
  for (const thread of recentRest) {
    const key = dayKey(thread.updatedAt);
    days.set(key, [...(days.get(key) ?? []), thread]);
  }
  const dayLabel = (key: string) =>
    key === today
      ? t("Today")
      : key === yesterday
        ? t("Yesterday")
        : new Date(key).toLocaleDateString(locale, { month: "short", day: "numeric" });

  // By-project grouping view
  const projectGroups = new Map<string, { label: string; items: AgentThread[] }>();
  if (groupByProject) {
    for (const thread of all.filter((item) => !item.pinnedAt && !settledOlder.includes(item))) {
      const state = stateOf(thread);
      const key = thread.projectId
        ? `proj:${thread.projectId}`
        : state.kind === "proactive"
          ? "proactive"
          : "direct";
      const label = thread.projectName
        ? thread.projectName
        : state.kind === "proactive"
          ? t("Proactive checks")
          : t("Direct chats");
      const entry = projectGroups.get(key) ?? { label, items: [] };
      entry.items.push(thread);
      projectGroups.set(key, entry);
    }
  }

  let togglePlaced = false;
  const sectionHeader = (label: string, count?: number, showGroupToggle = false) => {
    const attachToggle = showGroupToggle && !togglePlaced;
    if (attachToggle) togglePlaced = true;
    return (
      <div className="flex items-center justify-between px-2 pb-1 pt-3 first:pt-1 text-caption font-medium text-faint">
        <span className="truncate">{label}</span>
        {attachToggle ? (
          <button
            type="button"
            data-testid="my-agent-group-toggle"
            onClick={() => setGroupByProject((prev) => !prev)}
            className={`rounded-[5px] px-1.5 py-[1px] text-caption transition-colors ${
              groupByProject
                ? "bg-elevated font-medium text-text"
                : "text-faint hover:bg-elevated hover:text-text"
            }`}
            title={t(groupByProject ? "Switch to chronological order" : "Group conversations by project")}
          >
            {t("By project")}
          </button>
        ) : count !== undefined ? (
          <span className="tabular-nums text-faint">{count}</span>
        ) : null}
      </div>
    );
  };

  return (
    <aside
      style={{
        width: variant === "drawer" ? 264 : Math.max(220, Math.min(380, width)),
      }}
      className={`relative h-full shrink-0 flex-col border-r border-border bg-bg ${
        variant === "drawer" ? "flex" : "hidden @[640px]:flex"
      }`}
    >
      {/* Crisp single-line 52px header */}
      <div
        className="flex h-[52px] shrink-0 items-center gap-2 border-b border-border pl-3.5 pr-2.5"
        data-testid="my-agent-header"
      >
        <span className="shrink-0 whitespace-nowrap text-body font-semibold text-text">
          {t("My agent")}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              if (searching) {
                setQuery("");
                setError(null);
              }
              setSearching(!searching);
            }}
            aria-label={t(searching ? "Close search" : "Search conversations")}
            title={t(searching ? "Close search" : "Search conversations")}
            className={`flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] transition-colors ${
              searching ? "bg-elevated text-text" : "text-muted hover:bg-elevated hover:text-text"
            }`}
          >
            {searching ? <X size={14} /> : <Search size={14} />}
          </button>
          <Link
            data-testid="agent-new-chat"
            href={`/${workspaceId}/agent`}
            onClick={onNavigate}
            aria-label={t("New chat")}
            title={t("New chat")}
            className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-elevated hover:text-text"
          >
            <SquarePen size={14} />
          </Link>
          <Link
            href={settingsHref(workspaceId, "general")}
            scroll={false}
            onClick={onNavigate}
            data-testid="my-agent-settings-open"
            aria-label={t("My agent settings")}
            title={t("My agent settings")}
            className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-elevated hover:text-text"
          >
            <SlidersHorizontal size={14} />
          </Link>
          {variant === "docked" && onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              data-testid="my-agent-sidebar-collapse"
              aria-label={t("Hide conversations")}
              title={t("Hide conversations")}
              className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-elevated hover:text-text"
            >
              <PanelLeftClose size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Expandable Search Input */}
      {searching && (
        <div className="px-2.5 pb-1 pt-2">
          <label className="flex h-[30px] min-w-0 cursor-text items-center gap-2 rounded-[8px] border border-border-strong bg-bg px-2.5 text-small text-text">
            <Search size={13} className="shrink-0 text-muted" aria-hidden="true" />
            <input
              autoFocus
              data-testid="agent-conversation-search"
              aria-label={t("Search conversations")}
              placeholder={t("Search titles and messages")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("");
                  setError(null);
                  setSearching(false);
                }
              }}
              className="h-full w-full min-w-0 flex-1 border-0 bg-transparent p-0 text-inherit placeholder:text-faint focus:outline-none"
            />
          </label>
        </div>
      )}

      {/* Thread List */}
      <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3 pt-1.5">
        {error && (
          <p role="alert" className="px-2 py-1 text-small text-danger">
            {t(error)}{" "}
            <button type="button" onClick={() => retry.current()} className="underline">
              {t("Retry")}
            </button>
          </p>
        )}
        {query ? (
          <>
            {result?.query !== query && !error ? (
              <p className="px-2 py-1.5 text-small text-faint">{t("Loading…")}</p>
            ) : result?.query === query && result.items.length === 0 ? (
              <p className="px-2 py-1.5 text-small text-faint">{t("No matches.")}</p>
            ) : (
              result?.query === query && result.items.map(row)
            )}
            {result?.query === query && result.nextOffset !== null && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void more()}
                className="px-2.5 py-2 text-left text-meta text-faint hover:text-text"
              >
                {t("Load more")}
              </button>
            )}
          </>
        ) : (
          <>
            {pinned.length > 0 && (
              <div>
                {sectionHeader(t("Pinned"), pinned.length, true)}
                {pinned.map(row)}
              </div>
            )}
            {groupByProject ? (
              [...projectGroups.entries()].map(([key, group]) => (
                <div key={key}>
                  {sectionHeader(group.label, group.items.length, true)}
                  {group.items.map(row)}
                </div>
              ))
            ) : (
              <>
                {working.length > 0 && (
                  <div data-testid="my-agent-working">
                    {sectionHeader(t("Working"), working.length, true)}
                    {working.map(row)}
                  </div>
                )}
                {waiting.length > 0 && (
                  <div data-testid="my-agent-needs-you">
                    {sectionHeader(t("Needs you"), waiting.length, true)}
                    {waiting.map(row)}
                  </div>
                )}
                {[...days.entries()].map(([key, items]) => (
                  <div key={key}>
                    {sectionHeader(dayLabel(key), items.length, true)}
                    {items.map(row)}
                  </div>
                ))}
                {proactiveList.length > 0 && (
                  <div>
                    {sectionHeader(t("Proactive checks"), proactiveList.length, true)}
                    {proactiveList.map(row)}
                  </div>
                )}
              </>
            )}

            {settledOlder.length > 0 && (
              <div className="mt-1">
                <button
                  type="button"
                  onClick={() => setOlderOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-meta tabular-nums text-faint transition-colors hover:bg-surface hover:text-text"
                >
                  <span>{t("Earlier · {count}", { count: String(settledOlder.length) })}</span>
                  {olderOpen ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
                </button>
                {olderOpen && <div className="mt-0.5 flex flex-col gap-0.5">{settledOlder.map(row)}</div>}
              </div>
            )}

            {all.length === 0 && !error && (
              <div className="mt-10 px-3 text-center" data-testid="agent-threads-empty">
                <p className="m-0 text-small text-muted">{t("No conversations yet")}</p>
                <p className="mt-1 text-meta leading-relaxed text-faint">
                  {t("Your chats and task runs with My agent show up here.")}
                </p>
              </div>
            )}
            {historyOffset !== null && all.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void more()}
                className="mt-auto px-2.5 py-2 text-left text-meta text-faint hover:text-text"
              >
                {t("Load older")}
              </button>
            )}
          </>
        )}
      </nav>

      {/* Orca-inspired real multi-harness quota strip */}
      <AgentQuotaStrip workspaceId={workspaceId} engines={engines} activeEngine={activeEngine} />

      {variant === "docked" && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuenow={width}
          aria-label={t("Resize conversations")}
          className="group absolute inset-y-0 -right-1 z-10 flex w-2 cursor-col-resize touch-none items-center justify-center focus-visible:outline-none"
          onDoubleClick={() => setWidth(256)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              setWidth(Math.max(220, Math.min(380, width + (e.key === "ArrowRight" ? 10 : -10))));
            }
          }}
          onPointerDown={(e) => {
            const start = e.clientX,
              initial = width,
              target = e.currentTarget;
            target.setPointerCapture(e.pointerId);
            const move = (event: PointerEvent) =>
              setWidth(Math.max(220, Math.min(380, initial + event.clientX - start)));
            const end = () => {
              target.removeEventListener("pointermove", move);
              target.removeEventListener("pointerup", end);
              target.removeEventListener("pointercancel", end);
            };
            target.addEventListener("pointermove", move);
            target.addEventListener("pointerup", end);
            target.addEventListener("pointercancel", end);
          }}
        >
          <span className="h-full w-px bg-transparent transition-colors group-hover:bg-border-strong group-focus-visible:bg-border-strong" />
        </div>
      )}
    </aside>
  );
}
