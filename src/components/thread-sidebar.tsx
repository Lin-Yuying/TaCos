"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ChevronDown,
  Clock,
  Folder,
  LoaderCircle,
  PanelLeftClose,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { ThreadMenu } from "@/components/thread-menu";
import { ProjectIcon } from "@/components/icons";
import { AgentFace } from "@/components/team-view";
import { AssigneeAvatar } from "@/components/issue-table";
import { useUI } from "@/components/ui-context";
import { useLocale, useT } from "@/components/i18n-context";
import { useStoredJson } from "@/lib/use-stored-json";
import { usePrimaryModifier } from "@/lib/ui/platform";
import {
  searchAgentThreadsAction,
  setAgentThreadUnreadAction,
} from "@/app/agent-actions";
import type { AgentHarnessOption } from "@/lib/ai-constants";
import type { AgentThread } from "@/lib/agent-threads";
import type { MyAgentHeader, MyAgentRowState } from "@/lib/org/my-agent";
import { formatPersonalAutomationTitle } from "@/lib/org/personal-automation-text";
import { useMyAgentSettingsHref } from "@/components/my-agent-settings";

const hhmm = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};

export type SidebarViewer = {
  displayName: string;
  avatar: string | null;
};

/**
 * 1:1 Golden Ratio (246px + 56px rail = 302px = 23.6% of 1280px) docked conversation sidebar:
 * - Seamless bg-surface (#f9f9f9) shell with borderless 48px header (Search + Collapse only).
 * - Prominent 34px "+ New chat ⌘N" primary action button.
 * - Three lifecycle buckets: Ongoing (white elevated cards, with quiet By project toggle) ->
 *   Recent (unified 7-day list) -> Earlier · N (collapsible disclosure).
 * - Identity marks: TaCos AgentFace (Bot squircle) for agent-initiated threads vs user's own
 *   circular AssigneeAvatar for user-initiated threads; project icon anchored on line 2.
 * - Top-right timestamp fades out cleanly on hover so ThreadMenu's "..." occupies the exact slot.
 * - Quiet bottom "Agent settings" footer aligned with the left workspace rail Settings icon.
 */
export function ThreadSidebar({
  workspaceId,
  viewer,
  threads,
  hasMoreThreads = false,
  projects,
  activeId,
  runningThreadId = null,
  runningThreadIds,
  variant = "docked",
  onNavigate,
  onCollapse,
  rowStates,
}: {
  workspaceId: string;
  viewer?: SidebarViewer;
  myAgent: MyAgentHeader;
  rowStates: Record<string, MyAgentRowState>;
  threads: AgentThread[];
  hasMoreThreads?: boolean;
  projects: { id: string; name: string; color?: string; icon?: string | null }[];
  engines?: AgentHarnessOption[];
  activeEngine?: string;
  activeId?: string;
  runningThreadId?: string | null;
  runningThreadIds?: ReadonlySet<string>;
  variant?: "docked" | "drawer";
  onNavigate?: () => void;
  onCollapse?: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [olderOpen, setOlderOpen] = useState(false);
  const [moreStates, setMoreStates] = useState<Record<string, MyAgentRowState>>({});
  const states = { ...moreStates, ...rowStates };
  const settingsHref = useMyAgentSettingsHref();
  const modifier = usePrimaryModifier();
  const t = useT(),
    locale = useLocale() === "zh" ? "zh-CN" : "en-US",
    router = useRouter(),
    { scope, toast } = useUI();
  const [width, setWidth] = useStoredJson(`tacos.agent.sidebar.v4.${scope}`, 246),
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

  const stateOf = (thread: AgentThread): MyAgentRowState => states[thread.id] ?? { kind: "chat" };
  const isLiveChat = (thread: AgentThread) =>
    Boolean(runningThreadIds?.has(thread.id)) || runningThreadId === thread.id;
  const isWorking = (thread: AgentThread) => {
    const state = stateOf(thread);
    return (
      isLiveChat(thread) ||
      (state.kind === "task" && (state.state === "running" || state.state === "queued")) ||
      (state.kind === "project_track" && state.running)
    );
  };
  const needsYou = (thread: AgentThread) => {
    const state = stateOf(thread);
    return state.kind === "task" && state.state === "review";
  };
  // Hide silent 0-suggestion read-only proactive checks unless currently open or explicitly pinned,
  // eliminating "0 suggestions · read only" noise.
  const isQuietProactiveNoise = (thread: AgentThread) => {
    const state = stateOf(thread);
    return (
      state.kind === "proactive" &&
      state.suggestions === 0 &&
      !thread.pinnedAt &&
      !thread.unread &&
      thread.id !== activeId &&
      thread.messageCount <= 2
    );
  };

  const all = [
    ...new Map(
      [...older, ...threads, ...Object.values(changed).filter((thread): thread is AgentThread => Boolean(thread))]
        .filter((thread) => changed[thread.id] !== null)
        .map((thread) => [thread.id, thread])
    ).values(),
  ]
    .filter((thread) => !isQuietProactiveNoise(thread))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const now = Date.now();
  const timeLabel = (iso: string) => {
    const d = new Date(iso);
    const todayStr = new Date(now).toDateString();
    const yestStr = new Date(now - 86_400_000).toDateString();
    if (d.toDateString() === todayStr) return hhmm(iso);
    if (d.toDateString() === yestStr) return t("Yesterday");
    return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
  };

  const isOngoingThread = (thread: AgentThread) => {
    const state = stateOf(thread);
    return (
      Boolean(thread.pinnedAt) ||
      isWorking(thread) ||
      needsYou(thread) ||
      state.kind === "project_track" ||
      (state.kind === "peer_agent" && (thread.unread || state.autoRounds > 0)) ||
      (state.kind === "proactive" && (state.suggestions > 0 || thread.unread))
    );
  };

  const row = (thread: AgentThread, elevatedOngoing = false) => {
    const state = stateOf(thread);
    const live = isLiveChat(thread);
    const isAgentInitiated =
      state.kind === "proactive" ||
      state.kind === "project_track" ||
      state.kind === "peer_agent" ||
      state.kind === "briefing";
    const title =
      state.kind === "task"
        ? (thread.title.startsWith(`${state.identifier} `)
            ? thread.title.slice(state.identifier.length + 1)
            : thread.title) || t("New chat")
        : state.kind === "proactive"
          ? formatPersonalAutomationTitle(thread.title, t) || t("New chat")
          : state.kind === "briefing"
            ? t("Daily briefing")
            : thread.title || t("New chat");

    let rightSlot: React.ReactNode = (
      <span suppressHydrationWarning className="text-meta tabular-nums text-faint">
        {timeLabel(thread.updatedAt)}
      </span>
    );
    if (live || (state.kind === "task" && state.state === "running") || (state.kind === "project_track" && state.running)) {
      rightSlot = (
        <span
          title={t("Running")}
          aria-label={t("Running")}
          className="inline-flex h-[18px] w-[18px] items-center justify-center text-muted"
        >
          <LoaderCircle size={12} className="animate-spin" aria-hidden />
        </span>
      );
    } else if (state.kind === "task" && state.state === "queued") {
      rightSlot = (
        <span
          title={t("Queued")}
          aria-label={t("Queued")}
          className="inline-flex h-[18px] w-[18px] items-center justify-center text-faint"
        >
          <Clock size={12} aria-hidden />
        </span>
      );
    } else if (state.kind === "task" && state.state === "review") {
      rightSlot = (
        <span
          title={t("Needs review")}
          aria-label={t("Needs review")}
          className="inline-flex h-[18px] w-[18px] items-center justify-center"
        >
          <span className="h-2 w-2 rounded-full bg-[#e6922c]" />
        </span>
      );
    } else if (state.kind === "task" && state.state === "failed") {
      rightSlot = (
        <span
          title={t("Failed")}
          aria-label={t("Failed")}
          className="inline-flex h-[18px] w-[18px] items-center justify-center text-danger"
        >
          <AlertCircle size={12} aria-hidden />
        </span>
      );
    }

    const previewText =
      state.kind === "proactive"
        ? thread.lastPreview ||
          (state.suggestions > 0
            ? t(state.suggestions === 1 ? "1 suggestion" : "{count} suggestions", {
                count: String(state.suggestions),
              })
            : "")
        : state.kind === "task" && state.state === "failed" && state.error
          ? state.error
          : thread.lastPreview || (thread.messageCount === 0 ? t("New chat") : "");

    const showProjectOnLine2 = Boolean(thread.projectName) && !groupByProject;
    const isActive = thread.id === activeId;
    const cardCls = elevatedOngoing
      ? `border border-border-soft bg-bg shadow-[0_1px_2px_rgba(13,13,13,0.025)] transition-[border-color,box-shadow,background-color] ${
          isActive
            ? "border-border-strong/90 shadow-[0_2px_6px_-2px_rgba(13,13,13,0.07)]"
            : "hover:border-border-strong/60 hover:shadow-[0_2px_5px_-2px_rgba(13,13,13,0.05)]"
        }`
      : isActive
        ? "bg-active"
        : "hover:bg-elevated/75";

    const authorName = viewer?.displayName || thread.createdByName || t("You");

    return (
      <ThreadMenu key={thread.id} workspaceId={workspaceId} thread={thread} projects={projects}>
        <Link
          href={`/${workspaceId}/agent?thread=${thread.id}`}
          data-testid="my-agent-row"
          aria-current={isActive ? "page" : undefined}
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
          className={`flex flex-col gap-[3px] rounded-[9px] px-2.5 py-2 outline-none transition-colors focus-visible:ring-1 focus-visible:ring-border-strong ${cardCls}`}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="relative flex shrink-0 items-center">
              {isAgentInitiated ? (
                <AgentFace size={17} />
              ) : (
                <AssigneeAvatar displayName={authorName} avatar={viewer?.avatar ?? null} size={17} />
              )}
              {thread.unread && (
                <>
                  <span
                    className="absolute -right-0.5 -top-0.5 h-[6px] w-[6px] rounded-full bg-control-accent ring-[1.5px] ring-bg"
                    aria-hidden
                  />
                  <span className="sr-only">{t("Unread")}</span>
                </>
              )}
            </span>
            <span className="min-w-0 flex-1 truncate text-small font-medium leading-[1.38] text-text">
              {state.kind === "task" && (
                <span className="mr-1 font-mono text-caption font-normal text-faint">{state.identifier}</span>
              )}
              {title}
            </span>
            <span className="flex shrink-0 items-center transition-opacity duration-100 group-hover/row:opacity-0 group-focus-within/row:opacity-0 group-has-[[data-state=open]]/row:opacity-0">
              {rightSlot}
            </span>
          </span>

          {(showProjectOnLine2 || previewText) && (
            <span className="flex min-w-0 items-center gap-1 pl-[23px] text-meta leading-[1.35] text-faint">
              {showProjectOnLine2 && (
                <span title={thread.projectName} className="shrink-0">
                  <ProjectIcon color={thread.projectColor} icon={thread.projectIcon} size={11} />
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">
                {showProjectOnLine2
                  ? previewText
                    ? `${thread.projectName} · ${previewText}`
                    : thread.projectName
                  : previewText}
              </span>
            </span>
          )}
        </Link>
      </ThreadMenu>
    );
  };

  // Lifecycle ordering: Ongoing (unread agent-initiated / active runs / pinned) -> Recent (7d) -> Earlier
  const ongoing = all
    .filter(isOngoingThread)
    .sort((a, b) => {
      const rank = (tItem: AgentThread) => {
        const s = stateOf(tItem);
        if (s.kind === "proactive" && tItem.unread) return 0;
        if (isWorking(tItem) || needsYou(tItem)) return 1;
        if (s.kind === "proactive") return 2;
        return 3;
      };
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      if (a.pinnedAt && b.pinnedAt) return b.pinnedAt.localeCompare(a.pinnedAt);
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  const sevenDaysAgo = now - 7 * 86_400_000;
  const nonOngoing = all.filter((thread) => !isOngoingThread(thread));
  const recent = nonOngoing.filter(
    (thread) => new Date(thread.updatedAt).getTime() >= sevenDaysAgo || thread.id === activeId
  );
  const earlier = nonOngoing.filter(
    (thread) => new Date(thread.updatedAt).getTime() < sevenDaysAgo && thread.id !== activeId
  );

  // By-project grouping view
  type ProjectGroupBucket = {
    label: string;
    kind: "project" | "direct";
    color?: string;
    icon?: string | null;
    items: AgentThread[];
  };
  const projectGroups = new Map<string, ProjectGroupBucket>();
  if (groupByProject) {
    for (const thread of [...ongoing, ...recent]) {
      const key = thread.projectId ? `proj:${thread.projectId}` : "direct";
      const entry =
        projectGroups.get(key) ??
        (thread.projectId
          ? {
              label: thread.projectName,
              kind: "project" as const,
              color: thread.projectColor,
              icon: thread.projectIcon,
              items: [],
            }
          : { label: t("Personal chats"), kind: "direct" as const, items: [] });
      entry.items.push(thread);
      projectGroups.set(key, entry);
    }
  }

  const groupToggleButton = (
    <button
      type="button"
      data-testid="my-agent-group-toggle"
      aria-pressed={groupByProject}
      onClick={() => setGroupByProject((prev) => !prev)}
      className="shrink-0 text-meta font-normal text-faint transition-colors hover:text-text"
    >
      {t(groupByProject ? "By status" : "By project")}
    </button>
  );

  return (
    <aside
      style={{
        width: variant === "drawer" ? 264 : Math.max(220, Math.min(380, width)),
      }}
      className={`relative h-full shrink-0 flex-col bg-surface ${variant === "drawer" ? "flex border-r border-border-soft" : "hidden pr-2 @[640px]:flex"}`}
    >
      {/* Borderless 48px header: Title + ONLY Search & Collapse */}
      <div
        className="flex h-12 shrink-0 items-center justify-between gap-2 pl-2.5 pr-1"
        data-testid="my-agent-header"
      >
        <span className="truncate whitespace-nowrap text-body font-semibold text-text">
          {t("My agent")}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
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

      {/* Prominent 34px Primary Action: + New chat ⌘N */}
      <div className="px-1.5 pb-3">
        <Link
          data-testid="agent-new-chat"
          href={`/${workspaceId}/agent`}
          onClick={onNavigate}
          className="flex h-[34px] w-full items-center gap-2 rounded-[9px] border border-[rgba(13,13,13,0.08)] bg-bg px-2.5 text-small font-medium text-text shadow-[0_1px_2px_rgba(13,13,13,0.03)] transition-all hover:border-border-strong active:scale-[0.99]"
        >
          <Plus size={14} strokeWidth={1.9} aria-hidden />
          <span className="truncate">{t("New chat")}</span>
          <span className="ml-auto font-mono text-meta font-normal text-faint">
            {modifier}N
          </span>
        </Link>
      </div>

      {/* Expandable Search Field */}
      {searching && (
        <div className="px-1.5 pb-2.5">
          <label className="flex h-[30px] min-w-0 cursor-text items-center gap-2 rounded-[8px] border border-border-strong bg-bg px-2.5 text-small text-text focus-within:border-text">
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

      {/* Three-State Lifecycle Thread List */}
      <nav className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 pb-2">
        {error && (
          <p role="alert" className="px-2 py-1 text-small text-danger">
            {t(error)}{" "}
            <button type="button" onClick={() => retry.current()} className="underline">
              {t("Retry")}
            </button>
          </p>
        )}
        {query ? (
          <div className="space-y-1">
            {result?.query !== query && !error ? (
              <p className="px-2 py-1.5 text-small text-faint">{t("Loading…")}</p>
            ) : result?.query === query && result.items.length === 0 ? (
              <p className="px-2 py-1.5 text-small text-faint">{t("No matches.")}</p>
            ) : (
              result?.query === query && result.items.map((item) => row(item, isOngoingThread(item)))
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
          </div>
        ) : (
          <>
            {groupByProject ? (
              [...projectGroups.entries()].map(([key, group], idx) => (
                <div key={key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 px-2.5 pb-0.5 text-meta text-faint">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {group.kind === "project" ? (
                        <ProjectIcon color={group.color || "#6f6f6f"} icon={group.icon} size={11.5} />
                      ) : (
                        <Folder size={11.5} className="shrink-0 text-faint" aria-hidden />
                      )}
                      <span className="truncate">{group.label}</span>
                    </span>
                    {idx === 0 && groupToggleButton}
                  </div>
                  <div className="space-y-1">
                    {group.items.map((item) => row(item, isOngoingThread(item)))}
                  </div>
                </div>
              ))
            ) : (
              <>
                {ongoing.length > 0 && (
                  <div data-testid="my-agent-ongoing" className="space-y-1.5">
                    <div className="flex items-center justify-between px-2.5 pb-0.5 text-meta text-faint">
                      <span>{t("Ongoing")}</span>
                      {groupToggleButton}
                    </div>
                    <div className="space-y-1.5">
                      {ongoing.map((item) => row(item, true))}
                    </div>
                  </div>
                )}

                {recent.length > 0 && (
                  <div data-testid="my-agent-recent" className="space-y-0.5">
                    <div className="flex items-center justify-between px-2.5 pb-1 text-meta text-faint">
                      <span>{t("Recent")}</span>
                      {ongoing.length === 0 && groupToggleButton}
                    </div>
                    <div className="space-y-0.5">
                      {recent.map((item) => row(item, false))}
                    </div>
                  </div>
                )}
              </>
            )}

            {earlier.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setOlderOpen((prev) => !prev)}
                  className="flex h-8 w-full items-center justify-between rounded-[7px] px-2.5 text-meta tabular-nums text-faint transition-colors hover:bg-elevated/80 hover:text-text"
                >
                  <span>{t("Earlier · {count}", { count: String(earlier.length) })}</span>
                  <ChevronDown
                    size={12}
                    aria-hidden
                    className={`transition-transform duration-150 ${olderOpen ? "rotate-180" : ""}`}
                  />
                </button>
                {olderOpen && (
                  <div className="mt-0.5 space-y-0.5">
                    {earlier.map((item) => row(item, false))}
                  </div>
                )}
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

      {/* Quiet Footer aligned horizontally with Left Workspace Rail Settings icon */}
      <div className="shrink-0 px-1 pb-0.5 pt-1">
        <Link
          href={settingsHref(workspaceId, "general")}
          scroll={false}
          onClick={onNavigate}
          data-testid="my-agent-settings-open"
          className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2.5 text-small text-muted transition-colors hover:bg-elevated hover:text-text"
        >
          <SlidersHorizontal size={14} aria-hidden />
          <span className="truncate">{t("Agent settings")}</span>
          <span className="ml-auto shrink-0 text-meta text-faint">{t("Memory · Proactive")}</span>
        </Link>
      </div>

      {variant === "docked" && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuenow={width}
          aria-label={t("Resize conversations")}
          className="group absolute inset-y-0 right-0 z-10 flex w-2 cursor-col-resize touch-none items-center justify-center focus-visible:outline-none"
          onDoubleClick={() => setWidth(246)}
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
