"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, LoaderCircle, PanelLeftClose, Search, SlidersHorizontal, Sparkles, SquarePen, X } from "lucide-react";
import { ThreadMenu } from "@/components/thread-menu";
import { useUI } from "@/components/ui-context";
import { useLocale, useT } from "@/components/i18n-context";
import { useStoredJson } from "@/lib/use-stored-json";
import {
  searchAgentThreadsAction,
  setAgentThreadUnreadAction,
} from "@/app/agent-actions";
import type { AgentThread } from "@/lib/agent-threads";
import type { MyAgentHeader, MyAgentRowState } from "@/lib/org/my-agent";
import { formatPersonalAutomationTitle } from "@/lib/org/personal-automation-text";
import { useMyAgentSettingsHref } from "@/components/my-agent-settings";

const hhmm = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};
const dayKey = (iso: string) => new Date(iso).toDateString();

/**
 * design-final-20261204 p04/01: My agent on top, what it does below. Task runs that are working
 * and those waiting for the person come first; then every conversation by day.
 */
export function ThreadSidebar({
  workspaceId,
  threads,
  hasMoreThreads = false,
  projects,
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
  projects: { id: string; name: string }[];
  activeId?: string;
  runningThreadId?: string | null;
  variant?: "docked" | "drawer";
  onNavigate?: () => void;
  onCollapse?: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [moreStates, setMoreStates] = useState<Record<string, MyAgentRowState>>({});
  const states = { ...moreStates, ...rowStates };
  const settingsHref = useMyAgentSettingsHref();
  const t = useT(),
    locale = useLocale() === "zh" ? "zh-CN" : "en-US",
    router = useRouter(),
    { scope, toast } = useUI();
  const [width, setWidth] = useStoredJson(`tacos.agent.sidebar.v3.${scope}`, 268),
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
  const [changed,setChanged]=useState<Record<string,AgentThread|null>>({});
  // eslint-disable-next-line react-hooks/set-state-in-effect -- server updates replace older local edits
  useEffect(()=>{setChanged(old=>{const next={...old};for(const thread of threads){const local=next[thread.id];if(local && (thread.updatedAt>local.updatedAt || JSON.stringify(local)===JSON.stringify(thread)))delete next[thread.id];}return Object.keys(next).length===Object.keys(old).length?old:next;});},[threads]);
  const sequence = useRef(0),
    running = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const retry=useRef<()=>void>(()=>{});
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
          } else {retry.current=()=>setAttempt(old=>old+1);setError(response.error);}
        })
        .catch(() => {
          if (sequence.current === seq){retry.current=()=>setAttempt(old=>old+1);setError("Could not search conversations. Retry.");}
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
      const response = await searchAgentThreadsAction(
        workspaceId,
        query,
        offset,
      );
      if (seq !== sequence.current) return;
      if (!response.ok) {
        retry.current=()=>void more();setError(response.error);
        return;
      }
      setMoreStates((old) => ({ ...old, ...response.data.rowStates }));
      if (query)
        setResult((old) => ({
          query,
          items: [
            ...new Map(
              [...(old?.items ?? []), ...response.data.threads].map(
                (thread) => [thread.id, thread],
              ),
            ).values(),
          ],
          nextOffset: response.data.nextOffset,
        }));
      else {
        setOlder((old) => [...old, ...response.data.threads]);
        setHistoryOffset(response.data.nextOffset);
      }
      setError(null);
    } catch {
      retry.current=()=>void more();setError("Could not search conversations. Retry.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    const refresh=(event:Event)=>{
      const detail=(event as CustomEvent<{id:string;thread?:AgentThread|null}>).detail;
      if(!detail?.id)return;
      if("thread" in detail){
        setChanged(old=>({...old,[detail.id]:detail.thread??null}));
        setResult(old=>old?{...old,items:old.items.flatMap(thread=>thread.id!==detail.id?[thread]:detail.thread?[detail.thread]:[])}:old);
      } else setAttempt(old=>old+1);
    };
    window.addEventListener("tacos:thread-changed",refresh);
    return()=>window.removeEventListener("tacos:thread-changed",refresh);
  },[]);
  const all = [
    ...new Map(
      [...older, ...threads, ...Object.values(changed).filter((thread):thread is AgentThread=>Boolean(thread))].filter(thread=>changed[thread.id]!==null).map((thread) => [thread.id, thread]),
    ).values(),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pinned = all
    .filter((thread) => thread.pinnedAt)
    .sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? ""));
  const now = Date.now();
  const stateOf = (thread: AgentThread): MyAgentRowState => states[thread.id] ?? { kind: "chat" };
  const project = (thread: AgentThread) => thread.projectName || t("No project");
  const status = (thread: AgentThread) => {
    const state = stateOf(thread);
    const at = <span suppressHydrationWarning>{hhmm(thread.updatedAt)}</span>;
    if (state.kind === "proactive")
      return <>{t(state.suggestions === 1 ? "1 suggestion" : "{count} suggestions", { count: String(state.suggestions) })} · {t("read only")} · {at}</>;
    if (state.kind === "chat") {
      if (runningThreadId === thread.id) {
        return <><LoaderCircle size={11} className="mr-1 inline shrink-0 animate-spin text-muted" aria-hidden />{t("Running")}{thread.projectName ? <> · {thread.projectName}</> : null}</>;
      }
      return thread.projectName ? <>{thread.projectName} · {at}</> : at;
    }
    switch (state.state) {
      case "running":
        return <><LoaderCircle size={11} className="mr-1 inline shrink-0 animate-spin text-[#f2c94c]" aria-hidden />{t("Running")} · <span suppressHydrationWarning>{t("{count} min", { count: String(Math.max(1, Math.round((now - new Date(state.startedAt).getTime()) / 60_000))) })}</span> · {project(thread)}</>;
      case "queued":
        return <>{t("Queued")} · {project(thread)}</>;
      case "review":
        return <><span className="text-[#f2994a]">{t("Waiting for your review")}</span> · {at}</>;
      case "failed":
        return <><span className="text-[#d93025]">{t("Failed")}</span>{state.error ? <> · {state.error}</> : <> · {at}</>}</>;
      case "cancelled":
        return <>{t("Stopped")} · {project(thread)} · {at}</>;
      default:
        return <>{t("Done")} · {project(thread)} · {at}</>;
    }
  };
  const row = (thread: AgentThread) => {
    const state = stateOf(thread);
    return (
      <ThreadMenu key={thread.id} workspaceId={workspaceId} thread={thread} projects={projects}>
        <Link
          href={`/${workspaceId}/agent?thread=${thread.id}`}
          data-testid="my-agent-row"
          aria-current={thread.id === activeId ? "page" : undefined}
          onClick={() => {
            if (thread.unread)
              void setAgentThreadUnreadAction(workspaceId, thread.id, false).then((response) => {
                if (!response.ok) toast(t(response.error));
                else {
                  setChanged((old) => ({ ...old, [thread.id]: response.data }));
                  router.refresh();
                }
              });
            onNavigate?.();
          }}
          className={`block rounded-[7px] px-2.5 py-[6px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-border-strong ${thread.id === activeId ? "bg-active" : "hover:bg-surface"}`}
        >
          <span className="flex min-w-0 items-baseline gap-1.5">
            {thread.unread && <><span className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-accent" aria-hidden /><span className="sr-only">{t("Unread")}</span></>}
            {state.kind === "proactive" && <Sparkles size={13} className="shrink-0 self-center text-muted" aria-hidden />}
            {state.kind === "task" && <span className="shrink-0 text-meta tabular-nums text-faint">{state.identifier}</span>}
            <span className={`min-w-0 flex-1 truncate text-small ${thread.id === activeId ? "font-medium text-text" : "text-text"}`}>
              {state.kind === "task"
                ? (thread.title.startsWith(`${state.identifier} `) ? thread.title.slice(state.identifier.length + 1) : thread.title) || t("New chat")
                : state.kind === "proactive"
                  ? formatPersonalAutomationTitle(thread.title, t) || t("New chat")
                  : thread.title || t("New chat")}
            </span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center truncate text-meta tabular-nums text-faint">
            <span className="truncate">{status(thread)}</span>
          </span>
        </Link>
      </ThreadMenu>
    );
  };
  const heading = (label: string, count?: number) => (
    <h4 className="px-2.5 pb-1 pt-3.5 text-meta font-medium text-faint">
      {label}{count !== undefined && <span className="ml-1.5 tabular-nums text-faint">{count}</span>}
    </h4>
  );
  const isWorking = (thread: AgentThread) => {
    const state = stateOf(thread);
    return state.kind === "task" && (state.state === "running" || state.state === "queued");
  };
  const needsYou = (thread: AgentThread) => {
    const state = stateOf(thread);
    return state.kind === "task" && state.state === "review";
  };
  // Running first, then queued; each oldest first, as the runner takes them.
  const startedOf = (thread: AgentThread) => { const state = stateOf(thread); return state.kind === "task" ? `${state.state === "running" ? 0 : 1}${state.startedAt}` : ""; };
  const working = all.filter((thread) => !thread.pinnedAt && isWorking(thread)).sort((a, b) => startedOf(a).localeCompare(startedOf(b)));
  const waiting = all.filter((thread) => !thread.pinnedAt && needsYou(thread));
  const today = new Date(now).toDateString();
  const yesterday = new Date(now - 86_400_000).toDateString();
  const days = new Map<string, AgentThread[]>();
  for (const thread of all) {
    if (thread.pinnedAt || isWorking(thread) || needsYou(thread)) continue;
    const key = dayKey(thread.updatedAt);
    days.set(key, [...(days.get(key) ?? []), thread]);
  }
  const dayLabel = (key: string) =>
    key === today ? t("Today") : key === yesterday ? t("Yesterday") : new Date(key).toLocaleDateString(locale, { month: "short", day: "numeric" });
  return (
    <aside
      style={{
        width: variant === "drawer" ? 264 : Math.max(212, Math.min(420, width)),
      }}
      className={`relative h-full shrink-0 flex-col border-r border-border bg-bg ${variant === "drawer" ? "flex" : "hidden @[780px]:flex"}`}
    >
      <div className="flex h-[52px] shrink-0 items-center gap-2 border-b border-border px-3" data-testid="my-agent-header">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-border-soft bg-surface text-muted">
          <Bot size={15} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-semibold leading-tight text-text">{t("My agent")}</span>
          <span className="mt-0.5 block truncate text-caption leading-tight text-faint" title={`${myAgent.device ? (myAgent.online ? t("On your {device}", { device: t(myAgent.device) }) : t("Your {device} is offline", { device: t(myAgent.device) })) : t("No computer connected")} · ${t(myAgent.proactive ? "Proactive on" : "Proactive off")}`}>
            {myAgent.device ? (myAgent.online ? t("On your {device}", { device: t(myAgent.device) }) : t("Your {device} is offline", { device: t(myAgent.device) })) : t("No computer connected")}
            {" · "}{t(myAgent.proactive ? "Proactive on" : "Proactive off")}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <Link
            href={settingsHref(workspaceId, "general")}
            scroll={false}
            onClick={onNavigate}
            data-testid="my-agent-settings-open"
            aria-label={t("My agent settings")}
            title={t("My agent settings")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text"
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
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text"
            >
              <PanelLeftClose size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1.5 px-3 pb-1.5 pt-2.5">
        {searching ? (
          <label className="flex h-[30px] min-w-0 flex-1 cursor-text items-center gap-2 rounded-[8px] border border-border-strong bg-bg px-2 text-small text-text">
            <Search size={14} className="shrink-0 text-muted" aria-hidden="true" />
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
              onKeyDown={(e) => { if (e.key === "Escape") { setQuery(""); setError(null); setSearching(false); } }}
              className="h-full w-full min-w-0 flex-1 border-0 bg-transparent p-0 text-inherit placeholder:text-faint focus:outline-none"
            />
          </label>
        ) : (
          <Link
            data-testid="agent-new-chat"
            href={`/${workspaceId}/agent`}
            onClick={onNavigate}
            className="flex h-[30px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-border bg-bg text-small text-text transition-colors hover:bg-active"
          >
            <SquarePen size={13} className="shrink-0" />
            {t("New chat")}
          </Link>
        )}
        <button
          type="button"
          onClick={() => { if (searching) { setQuery(""); setError(null); } setSearching(!searching); }}
          aria-label={t(searching ? "Close search" : "Search conversations")}
          title={t(searching ? "Close search" : "Search conversations")}
          className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] border border-border bg-bg text-muted transition-colors hover:bg-active hover:text-text"
        >
          {searching ? <X size={14} /> : <Search size={14} />}
        </button>
      </div>
      <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto px-2 pb-3">
        {error && (
          <p role="alert" className="text-small text-danger">
            {t(error)}
            <button
              onClick={() => {
                retry.current();
              }}
            >
              {t("Retry")}
            </button>
          </p>
        )}
        {query ? (
          <>
            {result?.query !== query && !error ? (
              <p className="text-small">{t("Loading…")}</p>
            ) : result?.query === query && result.items.length === 0 ? (
              <p className="text-small">{t("No matches.")}</p>
            ) : (
              result?.query === query && result.items.map(row)
            )}
            {result?.query === query && result.nextOffset !== null && (
              <button
                disabled={busy}
                onClick={() => void more()}
                className="p-2 text-small"
              >
                {t("Load more")}
              </button>
            )}
          </>
        ) : (
          <>
            {pinned.length > 0 && (
              <>
                {heading(t("Pinned"))}
                {pinned.map(row)}
              </>
            )}
            {working.length > 0 && <div data-testid="my-agent-working">{heading(t("Working"), working.length)}{working.map(row)}</div>}
            {waiting.length > 0 && <div data-testid="my-agent-needs-you">{heading(t("Needs you"), waiting.length)}{waiting.map(row)}</div>}
            {[...days.entries()].map(([key, items]) => (
              <div key={key}>
                <h4 suppressHydrationWarning className="px-2.5 pb-1 pt-3.5 text-meta font-medium text-faint">{dayLabel(key)}</h4>
                {items.map(row)}
              </div>
            ))}
            {all.length === 0 && !error && (
              <div className="mt-10 px-3 text-center" data-testid="agent-threads-empty">
                <p className="m-0 text-small text-muted">{t("No conversations yet")}</p>
                <p className="mt-1 text-meta leading-relaxed text-faint">{t("Your chats and task runs with My agent show up here.")}</p>
              </div>
            )}
            {historyOffset !== null && all.length > 0 && (
              <button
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
      {variant === "docked" && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuenow={width}
          aria-label={t("Resize conversations")}
          className="group absolute inset-y-0 -right-1 z-10 flex w-2 cursor-col-resize touch-none items-center justify-center focus-visible:outline-none"
          onDoubleClick={() => setWidth(268)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              setWidth(
                Math.max(
                  212,
                  Math.min(420, width + (e.key === "ArrowRight" ? 10 : -10)),
                ),
              );
            }
          }}
          onPointerDown={(e) => {
            const start = e.clientX,
              initial = width,
              target = e.currentTarget;
            target.setPointerCapture(e.pointerId);
            const move = (event: PointerEvent) =>
              setWidth(
                Math.max(212, Math.min(420, initial + event.clientX - start)),
              );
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
          <span aria-hidden className="h-10 w-[3px] rounded-full bg-transparent transition-[background-color,height] duration-150 ease-out group-hover:bg-border-strong group-focus-visible:bg-border-strong group-active:h-16 group-active:bg-muted" />
        </div>
      )}
    </aside>
  );
}
