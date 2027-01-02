"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight, AtSign, Bell, BellOff, Bot, Check, CheckCheck, ChevronLeft, ChevronRight, CircleAlert, CircleX, CornerDownLeft, Ellipsis,
  Eye, FileText, Info, Inbox, ListFilter, MessageSquare, Settings, Trash2, User, UserCheck, X,
} from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { OtterMark } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { useUI, NOTIFICATIONS_READ } from "@/components/ui-context";
import { Menu, MenuItem } from "@/components/menu";
import { Modal } from "@/components/ui/modal";
import { PRIMARY_BTN } from "@/components/ui/page-head";
import {
  archiveInboxMatchesAction,
  previewInboxArchiveAction,
  undoInboxArchiveAction,
  deleteNotificationAction,
  loadNotificationsAction,
  markNotificationReadAction,
  markNotificationUnreadAction,
  markNotificationsReadAction,
  muteNotificationScopeAction,
  restoreNotificationsAction,
  saveNotificationPrefsAction,
  setNotificationStateAction,
  snoozeNotificationAction,
  unmuteNotificationScopeAction,
} from "@/app/workspace-misc-actions";
import { inboxPaneAction, inboxReviewsAction } from "@/app/inbox-actions";
import { addCommentAction, reviewIssueAction } from "@/app/actions";
import { answerDelegationAction, reviewDelegationAction } from "@/app/agent-actions";
import { dismissSuggestionAction, letItDoItAction } from "@/app/my-agent-actions";
import type { InboxShow, NotificationCounts, NotificationMute, NotificationRow } from "@/lib/issues";
import type { InboxFace, InboxPane, InboxReview, PaneCard, PaneEvent } from "@/lib/org/inbox";
import { parseLegacyNotificationBody, type NotificationData } from "@/lib/notification-data";
import { isReviewNotification } from "@/lib/notification-constants";
import { useT } from "@/components/i18n-context";

/**
 * Inbox (design-final-20261204 p01, p05/03–04): a list on the left with Unread, Review and All,
 * and the selected row's task on the right with the card the reader acts on — a run to review,
 * an approval an agent waits on, a squad that hit its handoff limit. 3.0's snooze, mute,
 * delete, preferences and batch archive (Clear all) stay, in the row menu and the more menu.
 */
export type InboxViewName = "unread" | "review" | "all";
type EventGroup = { id: string; label: string };
type Props = {
  workspaceId: string;
  items: NotificationRow[];
  nextCursor: string | null;
  view: InboxViewName;
  show: InboxShow;
  initialQuery: string;
  counts: NotificationCounts;
  reviews: InboxReview[];
  faces: Record<string, string | null>;
  prefs: Record<string, boolean>;
  mutes: NotificationMute[];
  eventGroups: EventGroup[];
};
type InboxRow = { key: string; review: InboxReview | null; item: NotificationRow | null };
type Undo = { message: string; run: () => Promise<{ ok: boolean; error?: string }> };
type T = ReturnType<typeof useT>;

// A row read here stays in Unread until the reader opens another row; this has to outlive the
// component, because a server refresh re-mounts the view.
type InboxMemory = { kept: Set<string> };
const inboxMemory = new Map<string, InboxMemory>();
function memoryFor(workspaceId: string): InboxMemory {
  let memory = inboxMemory.get(workspaceId);
  if (!memory) {
    memory = { kept: new Set() };
    inboxMemory.set(workspaceId, memory);
  }
  return memory;
}

const SHOW: { id: InboxShow; label: string; icon: ReactNode }[] = [
  { id: "everything", label: "Everything", icon: <Inbox /> },
  { id: "decision", label: "Needs your decision", icon: <CircleAlert /> },
  { id: "suggestions", label: "Suggestions", icon: <Bot /> },
  { id: "reviews", label: "Reviews", icon: <Eye /> },
  { id: "mentions", label: "Mentions", icon: <AtSign /> },
  { id: "assigned", label: "Assigned", icon: <User /> },
];

const AGENT_TYPES = new Set(["handoff_done", "handoff_failed", "handoff_waiting", "delegation_started", "delegation_review", "delegation_failed", "delegation_changes_requested", "agent_suggestion"]);
const GHOST = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text disabled:opacity-40 [&>svg]:size-3.5";
const PRIMARY = `${PRIMARY_BTN} disabled:opacity-40`;
const ICON = "grid size-[30px] place-items-center rounded-lg text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-4";
const TAB = "inline-flex h-[26px] items-center gap-1.5 rounded-md px-2 text-small transition-colors";
const MENU_ICON = "[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted";

function dataFor(item: NotificationRow): NotificationData {
  const parsed = parseLegacyNotificationBody(item.type, item.body);
  if (!item.data) return parsed ?? {};
  if (!parsed) return item.data;
  return { ...parsed, ...item.data };
}

function actorNameFor(item: NotificationRow, data: NotificationData): string {
  const explicit = data.actorName?.trim();
  if (explicit) return explicit;
  const body = item.body.trim();
  if (!body) return "";
  const enMatch = body.match(/^(.+?)\s+(?:assigned you to|commented on|replied to|mentioned you|approved|requested changes|claimed|released|handed|reported|added|moved)\b/i);
  if (enMatch?.[1]?.trim()) return enMatch[1].trim();
  const zhMatch = body.match(/^(.+?)\s*(?:把任务分配给|给你分了|分配给你|评论了|回复了|提及了|提到了|批准了|要求修改)/);
  if (zhMatch?.[1]?.trim()) return zhMatch[1].trim();
  if (
    ["doc_mentioned", "doc_commented", "mentioned", "claimed", "released", "claim_transferred", "blocker"].includes(item.type) &&
    body.length <= 40 &&
    !body.includes("\n") &&
    !/[。！？.!?]/.test(body)
  ) {
    return body;
  }
  return "";
}

function isAgentActorName(type: string, actorName: string): boolean {
  return AGENT_TYPES.has(type) || /^Agent(\s*\(|$)/i.test(actorName) || actorName === "MCP agent" || actorName.startsWith("API · ");
}

/** The 3.0 sentence: the row's tooltip, and its headline when there is no shorter one. */
function sentence(item: NotificationRow, t: T): string {
  const data = dataFor(item);
  const name = actorNameFor(item, data);
  const person = name || t("Someone");
  const title = data.title ?? item.issueTitle;
  switch (item.type) {
    case "assigned":
      return t("{name} assigned you to “{title}”", { name: person, title });
    case "mentioned":
      return data.agentName ? t("{name} mentioned your agent {agent}", { name: person, agent: data.agentName }) : t("{name} mentioned you", { name: person });
    case "review_request":
      return t("{name} created “{title}” and needs your review", { name: name || t("An agent"), title });
    case "review_decision":
      return data.decision === "approved" ? t("{name} approved “{title}”", { name: person, title }) : t("{name} requested changes on “{title}”", { name: person, title });
    case "commented":
      return data.replyToName ? t("{name} replied to your comment on “{title}”", { name: person, title }) : t("{name} commented on “{title}”", { name: person, title });
    case "project_commented":
      return t("{name} commented on “{title}”", { name: person, title });
    case "doc_mentioned":
      return data.agentName ? t("{name} mentioned your agent {agent} in a document", { name: person, agent: data.agentName }) : t("{name} mentioned you in a document", { name: person });
    case "doc_commented":
      return t("{name} commented on your document", { name: person });
    case "claimed":
      return t("{name} claimed a task you follow", { name: person });
    case "released":
      return t("{name} released a task you follow", { name: person });
    case "claim_transferred":
      return t("{name} handed a task to you", { name: person });
    case "blocker":
      return t("{name} reported a blocker", { name: person });
    case "view_added":
      return t("{name} added “{title}” to {view}", { name: person, title, view: data.viewName ?? t("a view you follow") });
    case "view_completed":
      return t("{name} moved “{title}” to {status} in {view}", { name: person, title, status: data.statusLabel ?? "", view: data.viewName ?? t("a view you follow") });
    case "automation":
      return t("{name}: {note}", { name: data.ruleName ?? (name || t("Automation")), note: data.note ?? "" });
    case "due_soon":
      return t("Due {date}: reminder", { date: data.date ?? item.body });
    case "handoff_done":
      return t("Your Agent finished {task}", { task: data.task ?? item.body });
    case "handoff_failed":
      return t("Your Agent could not finish {task}", { task: data.task ?? item.body });
    case "handoff_waiting":
      return t("Your Agent needs your approval on {task}", { task: data.task ?? item.body });
    case "delegation_started":
      return t("{name} started on {task}", { name: name || t("An agent"), task: data.task ?? item.body });
    case "delegation_review":
      return t("{name} finished {task} and needs your review", { name: name || t("An agent"), task: data.task ?? item.body });
    case "delegation_failed":
      return t("{name} could not finish {task}", { name: name || t("An agent"), task: data.task ?? item.body });
    case "delegation_changes_requested":
      return t("Changes requested on {task}", { task: data.task ?? item.body });
    case "workspace_deleted":
      return t("{name} deleted the workspace “{workspace}”", { name: data.ownerName ?? t("The owner"), workspace: data.workspaceName ?? "" });
    default:
      return item.body;
  }
}

/** A row's first line: who in bold, then what (p01). */
function headline(item: NotificationRow, t: T): { actor: string | null; rest: string } {
  const data = dataFor(item);
  const name = actorNameFor(item, data);
  const person = name || t("Someone");
  switch (item.type) {
    case "handoff_waiting": return { actor: t("My agent"), rest: t("needs your approval") };
    case "handoff_done": return { actor: t("My agent"), rest: t("finished") };
    case "handoff_failed": return { actor: t("My agent"), rest: t("could not finish") };
    case "delegation_started": return { actor: name || t("An agent"), rest: t("started") };
    case "delegation_review": return { actor: name || t("An agent"), rest: t("finished · needs your review") };
    case "delegation_failed": return { actor: name || t("An agent"), rest: t("run failed") };
    case "delegation_changes_requested": return { actor: null, rest: t("Changes requested") };
    case "agent_suggestion": return { actor: name || t("My agent"), rest: data.suggestion ? t("suggests {what}", { what: data.suggestion }) : t("has a suggestion") };
    case "mentioned": return { actor: person, rest: data.agentName ? t("mentioned {agent}", { agent: data.agentName }) : t("mentioned you") };
    case "assigned": return { actor: person, rest: t("assigned a task to you") };
    case "commented": return { actor: person, rest: data.replyToName ? t("replied to your comment") : t("commented") };
    case "project_commented": return { actor: person, rest: t("commented on the project") };
    case "review_request": return { actor: name || t("An agent"), rest: t("published a task for review") };
    case "review_decision": return { actor: person, rest: data.decision === "approved" ? t("approved your task") : t("requested changes") };
    case "doc_mentioned": return { actor: person, rest: t("mentioned you in a document") };
    case "doc_commented": return { actor: person, rest: t("commented on your document") };
    default: {
      const text = sentence(item, t);
      return name && text.startsWith(name) ? { actor: name, rest: text.slice(name.length).trim() } : { actor: null, rest: text };
    }
  }
}

function subline(item: NotificationRow, t: T): string {
  if (item.type === "project_commented") return item.data?.title ?? t("Project");
  if (item.pageId) return item.pageTitle ?? t("Deleted document");
  if (item.issueId) return `${item.issueIdentifier} · ${item.issueTitle}`;
  return t("Workspace");
}

function kindIcon(type: string): ReactNode {
  switch (type) {
    case "handoff_waiting": case "blocker": return <CircleAlert />;
    case "delegation_review": case "review_request": case "review_decision": return <Eye />;
    case "mentioned": case "doc_mentioned": return <AtSign />;
    case "assigned": case "claim_transferred": case "claimed": case "released": return <User />;
    case "delegation_failed": case "handoff_failed": return <CircleX />;
    case "commented": case "doc_commented": case "project_commented": return <MessageSquare />;
    case "agent_suggestion": return <Bot />;
    default: return <Bell />;
  }
}

function fallbackFaceIcon(type: string): ReactNode {
  switch (type) {
    case "assigned": case "claim_transferred": case "claimed": case "released": return <UserCheck />;
    case "commented": case "doc_commented": case "project_commented": return <MessageSquare />;
    case "mentioned": case "doc_mentioned": return <AtSign />;
    case "handoff_waiting": case "blocker": return <CircleAlert />;
    case "delegation_review": case "review_request": case "review_decision": return <Eye />;
    case "delegation_failed": case "handoff_failed": return <CircleX />;
    case "agent_suggestion": return <Bot />;
    default: return <Bell />;
  }
}

/** The kit avatar with the small kind badge at its lower right. */
function Face({ face, size, kind, fallbackIcon }: { face: InboxFace; size: number; kind?: ReactNode; fallbackIcon?: ReactNode }) {
  const unknown = !face.agent && !face.avatar && !face.name.trim();
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      {face.agent ? (
        <AgentFace size={size} />
      ) : unknown ? (
        <span
          aria-hidden
          className="grid shrink-0 place-items-center rounded-full bg-elevated text-muted [&>svg]:size-4"
          style={{ width: size, height: size }}
        >
          {fallbackIcon ?? kind ?? <Bell />}
        </span>
      ) : (
        <AssigneeAvatar displayName={face.name} avatar={face.avatar} size={size} />
      )}
      {kind && !unknown && <span className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-bg text-muted shadow-[0_0_0_1px_var(--color-border)] [&>svg]:size-2.5 [&>svg]:stroke-[2.25]">{kind}</span>}
    </span>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}
function dayLabel(iso: string, t: T): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(iso) === dayKey(today.toISOString())) return t("Today");
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return t("Yesterday");
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}
/** Row time: the clock for today and yesterday (they sit under a day heading), else the date. */
function rowTime(iso: string, t: T): string {
  const label = dayLabel(iso, t);
  const date = new Date(iso);
  return label === t("Today") || label === t("Yesterday") ? clock(date) : `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}
/** Pane time: "09:05" today, "Yesterday 18:10", else "Dec 2, 18:31". */
function paneTime(iso: string, t: T): string {
  const date = new Date(iso);
  const label = dayLabel(iso, t);
  if (label === t("Today")) return clock(date);
  if (label === t("Yesterday")) return `${t("Yesterday")} ${clock(date)}`;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${clock(date)}`;
}
/** How long a review has waited: "35m", "14h", "2d" (localized). */
function waited(iso: string, t: T): string {
  const minutes = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return t("{n}m", { n: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t("{n}h", { n: hours }) : t("{n}d", { n: Math.round(hours / 24) });
}

const PREF_DESCRIPTIONS: Record<string, string> = {
  assigned: "When someone assigns a task to you",
  comments: "New comments and replies on tasks or projects you follow",
  mentions: "When someone @mentions you or your agent",
  reviews: "Tasks or agent runs waiting for your review decision",
  claims: "When a followed task is claimed, released, or handed over",
  blockers: "When a blocker is reported on a task you follow",
  handoff: "Agent approval requests, completions, and failures",
  reminders: "Scheduled reminders before a task is due",
  views: "Tasks added to or completed in views you subscribe to",
  automations: "Notifications triggered by workspace automations",
};

function snoozePresets(t: T) {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const week = new Date(now);
  week.setDate(now.getDate() + 7);
  week.setHours(9, 0, 0, 0);
  return [
    { label: t("In 1 hour"), at: new Date(now.getTime() + 3600_000) },
    { label: t("Tomorrow at 9am"), at: tomorrow },
    { label: t("In 3 days"), at: new Date(now.getTime() + 3 * 86_400_000) },
    { label: t("In a week"), at: week },
  ];
}

function Kbd({ children }: { children: ReactNode }) {
  return <span className="mr-1 inline-grid h-4 min-w-4 place-items-center rounded border border-border px-[3px] font-mono text-caption tabular-nums text-faint">{children}</span>;
}

export function NotificationsView({
  workspaceId,
  items: initialItems,
  nextCursor: initialNextCursor,
  view,
  show,
  initialQuery,
  counts: initialCounts,
  reviews: initialReviews,
  faces,
  prefs: initialPrefs,
  mutes: initialMutes,
  eventGroups,
}: Props) {
  const t = useT();
  const router = useRouter();
  const { openIssue, openPage, confirm, toast } = useUI();
  const [items, setItems] = useState(initialItems);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [counts, setCounts] = useState(initialCounts);
  const [reviews, setReviews] = useState(initialReviews);
  const [prefs, setPrefs] = useState(initialPrefs);
  const [mutes, setMutes] = useState(initialMutes);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [pane, setPane] = useState<{ key: string; data: InboxPane | null } | null>(null);
  const [draft, setDraft] = useState("");
  const [snoozing, setSnoozing] = useState<string | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [mutedOpen, setMutedOpen] = useState(false);
  const [busy, setBusy] = useState<string[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef(new Set<string>());
  const loadMoreGen = useRef(0);
  const selectedKeyRef = useRef<string | null>(null);
  const memory = useRef(memoryFor(workspaceId));
  const composer = useRef<HTMLInputElement | null>(null);

  // Re-sync after router.refresh(): the server owns the rows and counts.
  useEffect(() => {
    setItems((old) => keepReadRows(old, initialItems, memory.current.kept));
    setNextCursor(initialNextCursor);
    setCounts(initialCounts);
    setReviews(initialReviews);
    setPrefs(initialPrefs);
    setMutes(initialMutes);
  }, [initialItems, initialNextCursor, initialCounts, initialReviews, initialPrefs, initialMutes]);

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  // The rows in the list, in order, keyed so the selection survives a refresh.
  const rows = useMemo((): InboxRow[] => view === "review"
    ? reviews.map((review) => ({ key: review.key, review, item: null }))
    : items.map((item) => ({ key: item.id, review: null, item })), [view, reviews, items]);
  const selected = rows.find((row) => row.key === selectedKey) ?? rows[0] ?? null;
  const selectedIndex = selected ? rows.indexOf(selected) : -1;
  useEffect(() => {
    selectedKeyRef.current = selected?.key ?? null;
  }, [selected?.key]);

  const targetOf = useCallback((row: InboxRow) => row.review
    ? { issueId: row.review.issueId }
    : row.item?.issueId && row.item.type !== "workspace_deleted" ? { notificationId: row.item.id } : null, []);


  function showUndo(message: string, run: () => Promise<{ ok: boolean; error?: string }>) {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ message, run });
    undoTimer.current = setTimeout(() => setUndo(null), 8000);
  }

  function markBusy(key: string, on: boolean) {
    if (on) pending.current.add(key);
    else pending.current.delete(key);
    setBusy([...pending.current]);
  }

  async function perform(key: string, work: () => Promise<{ ok: boolean; error?: string }>) {
    markBusy(key, true);
    setError(null);
    try {
      const result = await work();
      if (!result.ok) throw new Error(result.error ?? "Failed");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      markBusy(key, false);
    }
  }

  function refreshed() {
    window.dispatchEvent(new Event(NOTIFICATIONS_READ));
    router.refresh();
  }

  function applyCounts(delta: Partial<NotificationCounts>) {
    setCounts((old) => ({
      unread: Math.max(0, old.unread + (delta.unread ?? 0)),
      mentions: Math.max(0, old.mentions + (delta.mentions ?? 0)),
      assigned: Math.max(0, old.assigned + (delta.assigned ?? 0)),
      reviews: Math.max(0, old.reviews + (delta.reviews ?? 0)),
      all: Math.max(0, old.all + (delta.all ?? 0)),
    }));
  }

  /** Reading a row keeps it in Unread until the next row is opened, so it does not slide away. */
  async function markRead(item: NotificationRow) {
    const ok = await perform(item.id, () => markNotificationReadAction(workspaceId, item.id));
    if (!ok) return;
    memory.current.kept = new Set([item.id]);
    setItems((old) => old.map((row) => (row.id === item.id ? { ...row, state: "read", readAt: new Date().toISOString() } : row)));
    applyCounts({ unread: -1 });
    refreshed();
  }

  async function toggleRead(item: NotificationRow) {
    if (item.state === "unread") return markRead(item);
    const ok = await perform(item.id, () => markNotificationUnreadAction(workspaceId, item.id));
    if (!ok) return;
    setItems((old) => old.map((row) => (row.id === item.id ? { ...row, state: "unread", readAt: null } : row)));
    applyCounts({ unread: 1 });
    refreshed();
  }

  async function markDone(item: NotificationRow) {
    const previous = item.state === "unread" || item.state === "read" ? item.state : "read";
    const ok = await perform(`done:${item.id}`, () => setNotificationStateAction(workspaceId, item.id, "done"));
    if (!ok) return;
    removeLocally(item);
    showUndo(t("Notification archived"), () => setNotificationStateAction(workspaceId, item.id, previous));
    refreshed();
  }

  async function snooze(item: NotificationRow, at: Date | null) {
    const ok = await perform(`snooze:${item.id}`, () => snoozeNotificationAction(workspaceId, item.id, at ? at.toISOString() : null));
    if (!ok) return;
    setSnoozing(null);
    removeLocally(item);
    showUndo(t("Snooze removed"), () => snoozeNotificationAction(workspaceId, item.id, item.snoozedUntil));
    refreshed();
  }

  async function remove(item: NotificationRow) {
    const ok = await perform(`delete:${item.id}`, () => deleteNotificationAction(workspaceId, item.id));
    if (!ok) return;
    removeLocally(item);
    showUndo(t("Notification deleted"), () => restoreNotificationsAction(workspaceId, [item.id]));
    refreshed();
  }

  function removeLocally(item: NotificationRow) {
    memory.current.kept.delete(item.id);
    setItems((old) => old.filter((row) => row.id !== item.id));
    applyCounts({ unread: item.state === "unread" ? -1 : 0, all: -1, reviews: isReviewNotification(item.type) ? -1 : 0 });
  }

  async function markAll() {
    const ok = await perform("all", () => markNotificationsReadAction(workspaceId));
    if (!ok) return;
    setItems((old) => old.map((item) => (item.state === "unread" ? { ...item, state: "read", readAt: new Date().toISOString() } : item)));
    setCounts((old) => ({ ...old, unread: 0, mentions: 0, assigned: 0 }));
    refreshed();
  }

  /** Clear all: 3.0's batch archive, over every page of the current list and filter. */
  async function clearAll() {
    if (pending.current.has("archive-matches")) return;
    const filter = { tab: view === "all" ? "all" as const : "unread" as const, q: initialQuery, show };
    markBusy("archive-matches", true);
    setError(null);
    try {
      const preview = await previewInboxArchiveAction(workspaceId, filter);
      if (!preview.ok) throw new Error(preview.error);
      if (!preview.data.count) {
        setError(t("No active notifications match this filter."));
        return;
      }
      if (!(await confirm(t("Clear {count} notifications?", { count: preview.data.count }), {
        body: t("They move out of the Inbox. Snoozed notifications and reviews waiting for you stay."),
        action: t("Clear all"),
        tone: "primary",
      }))) return;
      const result = await archiveInboxMatchesAction(workspaceId, filter, preview.data);
      if (!result.ok) throw new Error(result.error);
      memory.current.kept.clear();
      showUndo(t("Cleared {count} notifications", { count: result.data.count }), () => undoInboxArchiveAction(workspaceId, result.data.receipt));
      refreshed();
    } catch (err) {
      setError(t(err instanceof Error ? err.message : "Failed"));
      refreshed();
    } finally {
      markBusy("archive-matches", false);
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    const gen = ++loadMoreGen.current;
    setLoadingMore(true);
    try {
      const result = await loadNotificationsAction(workspaceId, { tab: view === "all" ? "all" : "unread", q: initialQuery, cursor: nextCursor, show });
      if (loadMoreGen.current !== gen) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setItems((old) => {
        const known = new Set(old.map((item) => item.id));
        return [...old, ...result.data.rows.filter((row) => !known.has(row.id))];
      });
      setNextCursor(result.data.nextCursor);
    } catch (err) {
      if (loadMoreGen.current === gen) setError(err instanceof Error ? err.message : "Failed");
    } finally {
      if (loadMoreGen.current === gen) setLoadingMore(false);
    }
  }

  /** Picking a row shows it on the right and reads it at once, including the row already shown;
   * markRead keeps it in Unread until another row is read, so it does not slide away. The first row
   * shown on arrival was not picked and stays unread. */
  useEffect(() => {
    setMobileDetailOpen(false);
  }, [view, show]);

  function select(key: string) {
    setSelectedKey(key);
    setMobileDetailOpen(true);
    setDraft("");
    const item = items.find((row) => row.id === key);
    if (item?.state === "unread") void markRead(item);
  }

  /** E / Open task: the task's panel, or the document or project the notice is about. */
  function openTarget() {
    if (!selected) return;
    const item = selected.item;
    if (selected.review) openIssue(selected.review.issueId);
    else if (item?.type === "project_commented" && item.data?.projectId) {
      const query = new URLSearchParams({ tab: "overview" });
      if (item.data.commentId) query.set("overviewComment", item.data.commentId);
      router.push(`/${workspaceId}/projects/${encodeURIComponent(item.data.projectId)}?${query}`);
    } else if (item?.pageId) openPage(item.pageId);
    else if (item?.issueId && item.type !== "workspace_deleted") openIssue(item.issueId);
  }

  function go(next: InboxViewName, nextShow: InboxShow = show) {
    loadMoreGen.current += 1;
    setLoadingMore(false);
    memory.current.kept.clear();
    setSelectedKey(null);
    setPane(null);
    const params = new URLSearchParams({ tab: next });
    if (nextShow !== "everything" && next !== "review") params.set("show", nextShow);
    router.push(`/${workspaceId}/notifications?${params.toString()}`);
  }

  async function mute(item: NotificationRow, scopeType: "issue" | "page" | "project", scopeId: string, label: string) {
    const ok = await perform(`mute:${item.id}`, () => muteNotificationScopeAction(workspaceId, scopeType, scopeId, label));
    if (!ok) return;
    setMutes((old) => [...old, { scopeType, scopeId, label }]);
    refreshed();
  }

  async function unmute(muteRow: NotificationMute) {
    const ok = await perform(`unmute:${muteRow.scopeId}`, () => unmuteNotificationScopeAction(workspaceId, muteRow.scopeType, muteRow.scopeId));
    if (!ok) return;
    setMutes((old) => old.filter((row) => !(row.scopeType === muteRow.scopeType && row.scopeId === muteRow.scopeId)));
    refreshed();
  }

  async function savePrefs(next: Record<string, boolean>) {
    setPrefs(next);
    const ok = await perform("prefs", () => saveNotificationPrefsAction(workspaceId, next));
    if (!ok) {
      setPrefs(initialPrefs);
      return;
    }
    refreshed();
  }

  // The pane follows the selection (the first row until the reader picks one).
  const shownKey = selected?.key ?? null;
  useEffect(() => {
    if (!selected) return;
    const target = targetOf(selected);
    let stale = false;
    if (target) void inboxPaneAction(workspaceId, target).then((result) => { if (!stale) setPane({ key: selected.key, data: result.ok ? result.data : null }); });
    return () => { stale = true; };
    // Only a new selection loads the pane; the row object changes on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, workspaceId]);

  // --- acting on the card ----------------------------------------------------------------

  const data = pane && pane.key === selected?.key ? pane.data : null;

  async function afterDecision() {
    const activeKey = selectedKeyRef.current;
    const next = await inboxReviewsAction(workspaceId);
    if (next.ok) setReviews(next.data);
    const currentRow = latest.current.rows.find((row) => row.key === activeKey) ?? null;
    const target = currentRow ? targetOf(currentRow) : null;
    if (activeKey && target) {
      const result = await inboxPaneAction(workspaceId, target);
      if (selectedKeyRef.current === activeKey) {
        setPane({ key: activeKey, data: result.ok ? result.data : null });
      }
    }
    setDraft("");
    refreshed();
  }

  async function approve() {
    if (pending.current.has("decide")) return;
    const card = data?.card;
    if (!data || !card) return;
    if (card.kind === "review" && card.canReview) {
      if (await perform("decide", () => reviewDelegationAction(workspaceId, data.issueId, "approve"))) await afterDecision();
    } else if (card.kind === "published") {
      if (await perform("decide", () => reviewIssueAction(workspaceId, data.issueId, "approve"))) await afterDecision();
    }
  }

  // Annotations 2026-12-05 (p05): a box at the left of each review row; ticking it approves
  // the run or the published task without opening it. Request changes still needs the pane.
  async function approveRow(review: InboxReview) {
    if (pending.current.has(`approve:${review.key}`)) return;
    const done = await perform(`approve:${review.key}`, () => review.kind === "run"
      ? reviewDelegationAction(workspaceId, review.issueId, "approve")
      : reviewIssueAction(workspaceId, review.issueId, "approve"));
    if (!done) return;
    toast(t("Approved {task}", { task: review.identifier }));
    if (selectedKeyRef.current === review.key) await afterDecision();
    else {
      const next = await inboxReviewsAction(workspaceId);
      if (next.ok) setReviews(next.data);
      refreshed();
    }
  }

  async function requestChanges() {
    if (pending.current.has("decide")) return;
    const card = data?.card;
    if (!data || !card) return;
    if (card.kind === "suggestion") {
      const busySug = busySet.has(`suggestion:${card.suggestionId}`);
      return (
        <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
          <Face face={card.face} size={28} />
          <div className="min-w-0">
            <div className="flex h-7 items-center gap-2 text-small">
              <span><span className="font-semibold">{t("My agent")}</span> {t("sent a private reminder")}</span>
              <span className="ml-0.5 text-meta tabular-nums text-faint" suppressHydrationWarning>{paneTime(card.at, t)}</span>
            </div>
            <div className="mt-2 overflow-hidden rounded-xl border border-border" data-inbox-card="suggestion">
              <div className="space-y-1.5 px-4 py-3.5 text-prose leading-[1.68]">
                <p className="m-0 font-medium text-text">{card.title}</p>
                {card.detail && <p className="m-0 whitespace-pre-wrap text-body text-muted">{card.detail}</p>}
                {card.because && <p className="m-0 text-meta text-faint">{card.because}</p>}
              </div>
              <div className="flex items-center gap-2 border-t border-border-soft bg-surface py-2.5 pr-3 pl-4">
                <span className="text-meta text-faint">{t("Read-only · Not posted to project")}</span>
                <span className="flex-1" />
                {card.status === "open" ? (
                  <>
                    <button type="button" onClick={() => void decideSuggestion("dismiss")} disabled={busySug} className={GHOST}>{t("Dismiss")}</button>
                    <button type="button" onClick={() => void decideSuggestion("start")} disabled={busySug} className={PRIMARY}><Check />{t("Let it do it")}</button>
                  </>
                ) : (
                  <span className="text-small text-faint">{t(card.status === "started" ? "Started" : "Dismissed")}</span>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (card.kind === "published") {
      if (await perform("decide", () => reviewIssueAction(workspaceId, data.issueId, "reject"))) await afterDecision();
      return;
    }
    if (card.kind !== "review" || !card.canReview) return;
    if (!draft.trim()) {
      composer.current?.focus();
      return;
    }
    const note = draft.trim();
    if (await perform("decide", () => reviewDelegationAction(workspaceId, data.issueId, "request_changes", note))) await afterDecision();
  }

  async function answer(requestId: string, allow: boolean) {
    if (pending.current.has(`answer:${requestId}`)) return;
    const card = data?.card;
    if (!data || card?.kind !== "approval") return;
    if (await perform(`answer:${requestId}`, () => answerDelegationAction(workspaceId, data.issueId, card.runId, requestId, allow))) await afterDecision();
  }

  async function send() {
    if (!data || !draft.trim() || pending.current.has("send")) return;
    if (data.composer.mode === "changes") return requestChanges();
    const body = draft.trim();
    if (await perform("send", () => addCommentAction(workspaceId, data.issueId, body, { parentId: data.composer.replyTo }))) await afterDecision();
  }

  async function decideSuggestion(action: "start" | "dismiss") {
    if (!data || data.card?.kind !== "suggestion") return;
    const suggestionId = data.card.suggestionId;
    const threadId = data.card.threadId;
    const ok = await perform(`suggestion:${suggestionId}`, () =>
      action === "start" ? letItDoItAction(workspaceId, suggestionId) : dismissSuggestionAction(workspaceId, suggestionId)
    );
    if (!ok) return;
    toast(t(action === "start" ? "Started" : "Dismissed"));
    if (action === "start" && threadId) {
      router.push(`/${workspaceId}/agent?thread=${threadId}`);
      return;
    }
    await afterDecision();
  }

  // --- keyboard ------------------------------------------------------------------------------

  const latest = useRef({ rows, selectedIndex, data, prefsOpen, mutedOpen, view });
  useEffect(() => {
    latest.current = { rows, selectedIndex, data, prefsOpen, mutedOpen, view };
  });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.isContentEditable ||
          target.closest("button, a, input, textarea, select, [role='button'], [contenteditable='true']"))
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || document.querySelector("[role=dialog], [role=menu]")) return;
      const now = latest.current;
      if (now.prefsOpen || now.mutedOpen) return;
      const item = now.rows[now.selectedIndex]?.item ?? null;
      const move = (step: number) => {
        const next = now.rows[Math.min(now.rows.length - 1, Math.max(0, now.selectedIndex + step))];
        if (next) select(next.key);
      };
      if (event.key === "ArrowDown" || event.key === "j" || event.key === "J") { event.preventDefault(); move(1); return; }
      if (event.key === "ArrowUp" || event.key === "k" || event.key === "K") { event.preventDefault(); move(-1); return; }
      if (event.altKey && (event.key === "u" || event.key === "U")) { event.preventDefault(); void markAll(); return; }
      if (event.key === "e" || event.key === "E") { event.preventDefault(); openTarget(); return; }
      if (event.key === "Enter") {
        // Never auto-approve tool calls or reviews with a bare Enter keypress.
        const card = now.data?.card;
        if (card?.kind === "approval" || card?.kind === "review" || card?.kind === "published") return;
        event.preventDefault();
        composer.current?.focus();
        return;
      }
      if (now.view === "review" && (event.key === "a" || event.key === "A")) { event.preventDefault(); void approve(); return; }
      if (now.view === "review" && (event.key === "r" || event.key === "R")) { event.preventDefault(); void requestChanges(); return; }
      if (!item) return;
      if (event.key === "u" || event.key === "U") { event.preventDefault(); void toggleRead(item); }
      else if (event.key === "h" || event.key === "H") { event.preventDefault(); setSnoozing(item.id); }
      else if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); void remove(item); }
      else if (event.shiftKey && (event.key === "s" || event.key === "S")) {
        event.preventDefault();
        if (item.pageId) void mute(item, "page", item.pageId, item.pageTitle ?? t("Document"));
        else if (item.issueId) void mute(item, "issue", item.issueId, `${item.issueIdentifier} · ${item.issueTitle}`);
        else if (item.type === "project_commented" && item.data?.projectId) void mute(item, "project", item.data.projectId, item.data.title ?? t("Project"));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // The handlers read the latest render through `latest`; the listener is cheap to re-register.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, reviews, pane]);

  const busySet = new Set(busy);
  const reviewCount = reviews.length;
  const empty = rows.length === 0;
  const zero = empty && view === "unread" && show === "everything" && !initialQuery;
  const openShortcutLabel = selected?.item?.pageId
    ? t("Open document")
    : selected?.item?.type === "project_commented"
      ? t("Open project")
      : t("Open task");

  // --- render --------------------------------------------------------------------------------

  const tabClass = (on: boolean) => `${TAB} ${on ? "bg-elevated font-medium text-text" : "text-muted hover:text-text"}`;
  const tabs = (
    <div className="flex h-11 shrink-0 items-center gap-0.5 pr-3 pl-4" data-inbox-tabs>
      <button type="button" data-testid="inbox-tab-unread" onClick={() => go("unread")} title={counts.unread > 0 ? t("{count} unread", { count: counts.unread }) : undefined} className={tabClass(view === "unread")}>
        {t("Unread")}{counts.unread > 0 && <span aria-hidden className="size-[6px] rounded-full bg-accent" />}
      </button>
      <button type="button" data-testid="inbox-tab-review" onClick={() => go("review")} title={reviewCount > 0 ? t("{count} waiting for review", { count: reviewCount }) : undefined} className={tabClass(view === "review")}>
        {t("Review")}{reviewCount > 0 && <span aria-hidden className="size-[6px] rounded-full bg-[#f2994a]" />}
      </button>
      <button type="button" data-testid="inbox-tab-all" onClick={() => go("all")} className={tabClass(view === "all")}>{t("All")}</button>
      <span className="flex-1" />
      {!(empty && show === "everything") && (
        <Menu width={220} align="right" ariaLabel={t("Show")} triggerClassName={`${ICON} ${show !== "everything" ? "bg-elevated text-text" : ""}`} trigger={<ListFilter />}>
          {(close) => (
            <>
              <div className="px-2 pt-1.5 pb-1 text-small text-faint">{t("Show")}</div>
              {SHOW.map((entry) => (
                <MenuItem key={entry.id} active={show === entry.id} onSelect={() => { close(); go(view === "review" ? "all" : view, entry.id); }}>
                  <span className={`flex items-center gap-2.5 ${MENU_ICON}`}>{entry.icon}{t(entry.label)}</span>
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-inbox>
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-border pr-3 pl-5 max-[600px]:min-h-14 max-[600px]:border-b-0 max-[600px]:pl-4">
        <h1 className="m-0 text-prose font-semibold tracking-[-0.014em] max-[600px]:text-heading">{t("Inbox")}</h1>
        <span className="flex-1" />
        <button type="button" aria-label={t("Mark all read")} title={t("Mark all read")} disabled={counts.unread === 0 || busySet.has("all")} onClick={() => void markAll()} className={ICON}><CheckCheck /></button>
        <Menu width={248} align="right" ariaLabel={t("More")} triggerClassName={ICON} trigger={<Ellipsis />}>
          {(close) => (
            <>
              <MenuItem disabled={counts.unread === 0 || busySet.has("all")} onSelect={() => { close(); void markAll(); }}><span className={`flex items-center gap-2.5 ${MENU_ICON}`}><CheckCheck />{t("Mark all read")}</span></MenuItem>
              <MenuItem onSelect={() => { close(); setMutedOpen(true); }}><span className={`flex items-center gap-2.5 ${MENU_ICON}`}><BellOff />{t("Muted tasks and documents")}</span></MenuItem>
              <MenuItem onSelect={() => { close(); setPrefsOpen(true); }}><span className={`flex items-center gap-2.5 ${MENU_ICON}`}><Settings />{t("Notification preferences")}</span></MenuItem>
              <div className="-mx-1.5 my-1.5 h-px bg-border" />
              <MenuItem disabled={view === "review" || busySet.has("archive-matches")} onSelect={() => { close(); void clearAll(); }}><span className={`flex items-center gap-2.5 ${MENU_ICON}`}><Trash2 />{t("Clear all")}</span></MenuItem>
              <p className="m-0 px-2 pt-2 pb-1 text-small text-faint">{t("Notifications are kept for 90 days.")}</p>
            </>
          )}
        </Menu>
      </header>

      {error && <p role="alert" className="m-0 border-b border-border px-5 py-2 text-small text-danger">{t(error)}</p>}

      {zero ? (
        <>
          {tabs}
          <div className="flex flex-1 flex-col items-center pt-[150px] text-center max-[600px]:px-6 max-[600px]:pt-16" data-inbox-zero>
            <OtterMark className="mb-4 size-[72px] opacity-90" />
            <h2 className="m-0 mb-1.5 text-lead font-semibold">{t("You’re all caught up")}</h2>
            <p className="m-0 mb-4 max-w-[360px] text-body leading-[1.6] text-muted">{t("Agents show up here when they need a decision or a review. Turn on proactive mode and My agent sends suggestions too.")}</p>
            <button type="button" onClick={() => go("all")} className={GHOST}>{t("See everything")}</button>
          </div>
        </>
      ) : empty && view === "review" ? (
        <>
          <div className="border-b border-border">{tabs}</div>
          <div className="flex flex-1 flex-col items-center pt-[176px] text-center max-[600px]:px-6 max-[600px]:pt-16" data-inbox-review-empty>
            <OtterMark className="mb-4 size-[72px] opacity-90" />
            <h2 className="m-0 mb-1.5 text-lead font-semibold">{t("No tasks wait for review")}</h2>
            <p className="m-0 max-w-[360px] text-body leading-[1.6] text-muted">{t("When a task you assigned, or an agent you manage, finishes a run, it lands here with the result.")}</p>
          </div>
        </>
      ) : empty && view === "all" && show === "everything" && !initialQuery ? (
        <>
          <div className="border-b border-border">{tabs}</div>
          <div className="flex flex-1 flex-col items-center pt-[176px] text-center max-[600px]:px-6 max-[600px]:pt-16" data-inbox-all-empty>
            <OtterMark className="mb-4 size-[72px] opacity-90" />
            <h2 className="m-0 mb-1.5 text-lead font-semibold">{t("No notifications yet")}</h2>
            <p className="m-0 max-w-[360px] text-body leading-[1.6] text-muted">{t("Mentions, assignments, reviews, and agent updates will show up here.")}</p>
          </div>
        </>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[400px_minmax(0,1fr)] max-[600px]:relative max-[600px]:block">
          <div className="flex h-full min-h-0 flex-col border-r border-border max-[600px]:border-r-0">
            {tabs}
            {snoozing && (
              <div className="flex flex-wrap items-center gap-1.5 border-y border-border px-4 py-2 text-small" data-inbox-snooze>
                <span className="text-muted">{t("Snooze until")}</span>
                {snoozePresets(t).map((preset) => (
                  <button key={preset.label} type="button" className={GHOST} onClick={() => {
                    const item = items.find((row) => row.id === snoozing);
                    if (item) void snooze(item, preset.at);
                  }}>{preset.label}</button>
                ))}
                <button type="button" onClick={() => setSnoozing(null)} className="ml-auto text-small text-faint hover:text-text">{t("Cancel")}</button>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto pb-2" data-inbox-list>
              {empty && <p className="m-0 px-5 py-3 text-body text-faint">{t("Nothing here.")}</p>}
              {view === "review"
                ? <>
                  {!empty && <div className="px-5 pt-4 pb-1.5 text-meta font-medium text-faint">{t("Waiting longest first")}</div>}
                  {reviews.map((review) => renderReview(review))}
                </>
                : items.map((item, index) => (
                  <div key={item.id}>
                    {(index === 0 || dayKey(items[index - 1].createdAt) !== dayKey(item.createdAt)) && <div className="px-5 pt-4 pb-1.5 text-meta font-medium text-faint first:pt-2" suppressHydrationWarning>{dayLabel(item.createdAt, t)}</div>}
                    {renderRow(item)}
                  </div>
                ))}
              {nextCursor && view !== "review" && (
                <div className="px-5 pt-3">
                  <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className={GHOST}>{loadingMore ? t("Loading…") : t("Load more")}</button>
                </div>
              )}
            </div>
            <div className="flex shrink-0 gap-3 px-5 py-3 text-caption text-faint max-[600px]:hidden" data-inbox-keys>
              {view === "review"
                ? <><span><Kbd>A</Kbd>{t("Approve")}</span><span><Kbd>R</Kbd>{t("Request changes")}</span><span><Kbd>J</Kbd><Kbd>K</Kbd>{t("Next")}</span></>
                : <><span><Kbd>↑</Kbd><Kbd>↓</Kbd>{t("Move")}</span><span><Kbd>⏎</Kbd>{t("Reply")}</span><span><Kbd>E</Kbd>{openShortcutLabel}</span></>}
            </div>
          </div>
          <div className={`flex h-full min-h-0 min-w-0 flex-col max-[600px]:absolute max-[600px]:inset-0 max-[600px]:z-20 max-[600px]:bg-bg ${mobileDetailOpen && selected ? "" : "max-[600px]:hidden"}`}>
            {renderPane()}
          </div>
        </div>
      )}

      <Modal open={prefsOpen} onClose={() => setPrefsOpen(false)} title={t("Notification preferences")} bare className="max-w-[440px]">
        <div data-inbox-preferences>
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="m-0 text-lead font-semibold text-text">{t("Notification preferences")}</h2>
            <button type="button" aria-label={t("Close")} onClick={() => setPrefsOpen(false)} className={ICON}><X /></button>
          </div>
          <div className="flex flex-col gap-5 px-4 py-4 text-body">
            {eventGroups.map((group) => (
              <label key={group.id} className="flex cursor-pointer items-start gap-2.5 text-text">
                <input
                  type="checkbox"
                  checked={prefs[group.id] !== false}
                  onChange={(event) => void savePrefs({ ...prefs, [group.id]: event.target.checked })}
                  className="mt-0.5 size-4 shrink-0 rounded border-border accent-[var(--color-text)]"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-body text-text">{t(group.label)}</span>
                  {PREF_DESCRIPTIONS[group.id] && (
                    <span className="mt-1 block text-small leading-relaxed text-faint">{t(PREF_DESCRIPTIONS[group.id])}</span>
                  )}
                </span>
              </label>
            ))}
          </div>
        </div>
      </Modal>

      <Modal open={mutedOpen} onClose={() => setMutedOpen(false)} title={t("Muted tasks and documents")} bare className="max-w-[440px]">
        <div data-inbox-muted>
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="m-0 text-lead font-semibold text-text">{t("Muted tasks and documents")}</h2>
            <button type="button" aria-label={t("Close")} onClick={() => setMutedOpen(false)} className={ICON}><X /></button>
          </div>
          <div className="max-h-[60dvh] space-y-0.5 overflow-y-auto p-2">
            {mutes.length === 0 ? (
              <p className="m-0 px-2.5 py-2 text-body text-faint">{t("Nothing muted.")}</p>
            ) : empty && view === "all" && show === "everything" && !initialQuery ? (
        <>
          <div className="border-b border-border">{tabs}</div>
          <div className="flex flex-1 flex-col items-center pt-[176px] text-center max-[600px]:px-6 max-[600px]:pt-16" data-inbox-all-empty>
            <OtterMark className="mb-4 size-[72px] opacity-90" />
            <h2 className="m-0 mb-1.5 text-lead font-semibold">{t("No notifications yet")}</h2>
            <p className="m-0 max-w-[360px] text-body leading-[1.6] text-muted">{t("Mentions, assignments, reviews, and agent updates will show up here.")}</p>
          </div>
        </>
      ) : (
              mutes.map((muteRow) => (
                <div key={`${muteRow.scopeType}:${muteRow.scopeId}`} className="flex items-center gap-2 rounded-lg px-2.5 py-2 transition-colors hover:bg-surface">
                  <span className="min-w-0 flex-1 truncate text-body text-text">{muteRow.label || muteRow.scopeId}</span>
                  <button type="button" onClick={() => void unmute(muteRow)} className={GHOST}>{t("Unmute")}</button>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      {undo && (
        <div className="tacos-toast-enter fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 rounded-[10px] bg-bg py-1.5 pl-3.5 pr-1.5 text-body text-text shadow-[var(--shadow-popover)]" data-inbox-undo>
          <span>{undo.message}</span>
          <button
            type="button"
            onClick={() => {
              const action = undo.run;
              if (pending.current.has("undo")) return;
              void perform("undo", action).then((ok) => {
                if (!ok) return;
                setUndo((current) => (current?.run === action ? null : current));
                refreshed();
              });
            }}
            disabled={busySet.has("undo")}
            className="rounded-md bg-elevated px-2 py-0.5 font-medium text-text transition-[color,background-color,scale] duration-120 ease-out hover:bg-active active:scale-[0.97]"
          >
            {t("Undo")}
          </button>
        </div>
      )}
    </div>
  );

  function renderRow(item: NotificationRow) {
    const unread = item.state === "unread";
    const on = selected?.key === item.id;
    const noticeData = dataFor(item);
    const head = headline(item, t);
    const actorName = actorNameFor(item, noticeData);
    const agent = isAgentActorName(item.type, actorName);
    const face: InboxFace = { name: agent ? head.actor ?? "Agent" : actorName, agent, avatar: agent ? null : faces[actorName] ?? null };
    const projectId = item.issueProjectId || (item.type === "project_commented" ? item.data?.projectId : null);
    const muted = mutes.some((muteRow) =>
      (item.pageId && muteRow.scopeType === "page" && muteRow.scopeId === item.pageId) ||
      (item.issueId && muteRow.scopeType === "issue" && muteRow.scopeId === item.issueId) ||
      (projectId && muteRow.scopeType === "project" && muteRow.scopeId === projectId));
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => select(item.id)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            select(item.id);
          }
        }}
        title={sentence(item, t)}
        data-inbox-read={unread ? "false" : "true"}
        data-inbox-row={item.type}
        className={`group mx-2 grid cursor-default grid-cols-[32px_minmax(0,1fr)_auto] gap-3 rounded-[10px] px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring ${on ? "bg-active" : "hover:bg-surface"}`}
      >
        <Face face={face} size={32} kind={kindIcon(item.type)} fallbackIcon={fallbackFaceIcon(item.type)} />
        <div className="min-w-0">
          <div className={`truncate text-small ${unread ? "text-text" : "text-muted"}`}>
            {head.actor && <span className={unread ? "font-semibold" : "font-medium"}>{head.actor} </span>}{head.rest}
          </div>
          <div className="mt-0.5 truncate text-meta text-faint">{subline(item, t)}{muted ? ` · ${t("Muted")}` : ""}</div>
        </div>
        <div className="relative flex items-start">
          <span className="text-caption tabular-nums text-faint group-hover:invisible group-focus-within:invisible" suppressHydrationWarning>{rowTime(item.createdAt, t)}</span>
          <div className="absolute top-[-4px] right-[-6px] hidden group-hover:block group-focus-within:block" onClick={(event) => event.stopPropagation()}>
            <Menu width={200} align="right" ariaLabel={t("Notification options")} triggerClassName="grid size-7 place-items-center rounded-md text-faint hover:bg-elevated hover:text-text [&>svg]:size-4" trigger={<Ellipsis />}>
              {(close) => (
                <>
                  <MenuItem onSelect={() => { close(); void toggleRead(item); }}>{unread ? t("Mark read") : t("Mark unread")}</MenuItem>
                  <MenuItem onSelect={() => { close(); setSnoozing(item.id); }}>{t("Snooze…")}</MenuItem>
                  {item.pageId && <MenuItem onSelect={() => { close(); void mute(item, "page", item.pageId!, item.pageTitle ?? t("Document")); }}>{t("Mute this document")}</MenuItem>}
                  {item.issueId && <MenuItem onSelect={() => { close(); void mute(item, "issue", item.issueId, `${item.issueIdentifier} · ${item.issueTitle}`); }}>{t("Mute this task")}</MenuItem>}
                  {projectId && <MenuItem onSelect={() => { close(); void mute(item, "project", projectId, item.issueProjectName ?? item.data?.title ?? t("Project")); }}>{t("Mute this project")}</MenuItem>}
                  <MenuItem onSelect={() => { close(); void markDone(item); }}>{t("Done")}</MenuItem>
                  <MenuItem danger onSelect={() => { close(); void remove(item); }}>{t("Delete")}</MenuItem>
                </>
              )}
            </Menu>
          </div>
        </div>
      </div>
    );
  }

  function renderReview(review: InboxReview) {
    const on = selected?.key === review.key;
    const approving = busySet.has(`approve:${review.key}`);
    const reason = review.reason === "assigned" ? t("You assigned it")
      : review.reason === "manage" ? t("You manage {agent}", { agent: review.agentName })
      : review.reason === "created" ? t("You created it")
      : t("Published through an agent");
    return (
      <div
        key={review.key}
        role="button"
        tabIndex={0}
        onClick={() => select(review.key)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            select(review.key);
          }
        }}
        data-inbox-review={review.identifier}
        className={`mx-2 grid cursor-default grid-cols-[16px_32px_minmax(0,1fr)_auto] items-center gap-3 rounded-[10px] px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring ${on ? "bg-active" : "hover:bg-surface"}`}
      >
        <button type="button" role="checkbox" aria-checked={approving} disabled={approving}
          aria-label={t("Approve {task}", { task: review.identifier })} title={t("Approve")} data-review-approve
          onClick={(event) => { event.stopPropagation(); void approveRow(review); }}
          className={`grid size-4 place-items-center rounded-[4px] border transition-colors [&>svg]:size-3 ${approving ? "border-control-accent bg-control-accent text-white" : "border-border-strong text-transparent hover:border-border-strong hover:text-faint"}`}>
          <Check strokeWidth={3} />
        </button>
        <Face face={{ ...review.actor, avatar: review.actor.agent ? null : review.actor.avatar ?? faces[review.actor.name] ?? null }} size={32} kind={<Eye />} />
        <div className="min-w-0">
          <div className="truncate text-small text-text"><span className="font-semibold">{review.actor.name}</span> · {review.title}</div>
          <div className="mt-0.5 truncate text-meta text-faint">{review.identifier} · {reason}</div>
        </div>
        <span className="text-caption tabular-nums text-faint" suppressHydrationWarning>{waited(review.since, t)}</span>
      </div>
    );
  }

  function renderPane() {
    if (!selected) {
      return (
        <div className="flex min-w-0 flex-1 flex-col items-center justify-center px-10 text-center text-small text-faint">
          <OtterMark className="mb-3 size-12 opacity-40" />
          <p className="m-0 max-w-[44ch] text-pretty leading-relaxed">{t("Agents show up here when they need a decision or a review. Turn on proactive mode and My agent sends suggestions too.")}</p>
        </div>
      );
    }
    const item = selected.item;
    if (!data) {
      // Still loading, or a notice without a task (a document, a project, a deleted workspace).
      if (targetOf(selected) && pane?.key !== selected.key) return <div className="min-w-0" data-inbox-pane="loading" />;
      if (item && (item.pageId || item.type === "project_commented")) {
        const noticeData = dataFor(item);
        const actorName = actorNameFor(item, noticeData);
        const agent = isAgentActorName(item.type, actorName);
        const head = headline(item, t);
        const face: InboxFace = { name: agent ? head.actor ?? "Agent" : actorName, agent, avatar: agent ? null : faces[actorName] ?? null };
        const summary = sentence(item, t);
        const isDoc = Boolean(item.pageId);
        const resourceTitle = isDoc ? (item.pageTitle ?? t("Deleted document")) : (noticeData.title ?? t("Project"));
        const actionLabel = isDoc ? t("Open document") : t("Open project");
        const rawBody = item.body.trim();
        const excerpt = noticeData.detail?.trim() || noticeData.note?.trim() || (rawBody && rawBody !== actorName && rawBody !== summary ? rawBody : "");
        return (
          <div className="flex h-full min-h-0 min-w-0 flex-col" data-inbox-pane="notice">
            <div className="flex h-11 shrink-0 items-center gap-2 pr-4 pl-10 max-[600px]:border-b max-[600px]:border-border-soft max-[600px]:px-3">
              <button type="button" aria-label={t("Inbox")} onClick={() => setMobileDetailOpen(false)} className="-ml-1 hidden size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-active hover:text-text max-[600px]:inline-flex">
                <ChevronLeft size={18} aria-hidden />
              </button>
              <span className="flex min-w-0 items-center gap-1.5 truncate text-meta text-faint">
                {isDoc && <FileText size={13} className="shrink-0" aria-hidden />}
                <span className="shrink-0">{isDoc ? t("Document") : t("Project")}</span>
                <ChevronRight size={12} className="shrink-0" aria-hidden />
                <span className="truncate">{resourceTitle}</span>
              </span>
              <span className="flex-1" />
              <button type="button" onClick={openTarget} className={GHOST}>{actionLabel}<ArrowUpRight /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-4 pb-8 max-[600px]:px-4">
              <div className="flex max-w-[640px] flex-col">
                <h2 className="m-0 mb-5 text-heading font-semibold max-[600px]:mb-4 max-[600px]:text-lead">{resourceTitle}</h2>
                <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
                  <Face face={face} size={28} kind={kindIcon(item.type)} fallbackIcon={fallbackFaceIcon(item.type)} />
                  <div className="min-w-0">
                    <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-0.5 text-small">
                      <span>
                        {head.actor && <span className="font-semibold text-text">{head.actor} </span>}
                        <span className="text-muted">{head.rest}</span>
                      </span>
                      <span className="ml-0.5 text-meta tabular-nums text-faint" suppressHydrationWarning>{paneTime(item.createdAt, t)}</span>
                    </div>
                    <div className="mt-2 overflow-hidden rounded-xl border border-border bg-bg" data-inbox-card="notice">
                      <div className="space-y-2.5 px-4 py-3.5">
                        <p className="m-0 text-prose leading-[1.68] text-text">{summary}</p>
                        {excerpt && (
                          <div className="rounded-lg bg-surface px-3 py-2 text-body leading-relaxed text-muted [&_p]:m-0 [&_p+p]:mt-2">
                            <Markdown source={excerpt} prose />
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 border-t border-border-soft bg-surface py-2.5 pr-3 pl-4">
                        <span className="flex min-w-0 items-center gap-1.5 text-meta text-faint">
                          {isDoc && <FileText size={13} className="shrink-0" aria-hidden />}
                          <span className="truncate">{resourceTitle}</span>
                          <span aria-hidden>·</span>
                          <span className="shrink-0 tabular-nums" suppressHydrationWarning>{paneTime(item.createdAt, t)}</span>
                        </span>
                        <span className="flex-1" />
                        <button type="button" onClick={openTarget} className={PRIMARY}>{actionLabel}<ArrowUpRight /></button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      }
      return (
        <div className="flex min-w-0 flex-col px-10 pt-14 max-[600px]:px-4 max-[600px]:pt-3" data-inbox-pane="notice">
          <div className="mb-3 hidden items-center max-[600px]:flex">
            <button type="button" onClick={() => setMobileDetailOpen(false)} className="-ml-1.5 inline-flex h-8 items-center gap-1 rounded-lg px-2 text-small text-muted hover:bg-active hover:text-text">
              <ChevronLeft size={16} aria-hidden />{t("Inbox")}
            </button>
          </div>
          <p className="m-0 max-w-[640px] text-prose leading-[1.68] text-text">{item ? sentence(item, t) : ""}</p>
        </div>
      );
    }
    const canSend = !(data.card?.kind === "review" && !data.card.canReview);
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col" data-inbox-pane={data.card?.kind ?? "events"}>
        <div className="flex h-11 shrink-0 items-center gap-2 pr-4 pl-10 max-[600px]:border-b max-[600px]:border-border-soft max-[600px]:px-3">
          <button type="button" aria-label={t("Inbox")} onClick={() => setMobileDetailOpen(false)} className="-ml-1 hidden size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-active hover:text-text max-[600px]:inline-flex">
            <ChevronLeft size={18} aria-hidden />
          </button>
          <span className="flex min-w-0 items-center gap-1.5 truncate text-meta tabular-nums text-faint"><span className="truncate">{data.projectName}</span><ChevronRight size={12} className="shrink-0" /><span className="shrink-0">{data.identifier}</span></span>
          <span className="flex-1" />
          {data.card?.kind === "suggestion" && data.card.threadId && (
            <button
              type="button"
              onClick={() => router.push(`/${workspaceId}/agent?thread=${data.card?.kind === "suggestion" ? data.card.threadId : ""}`)}
              className={GHOST}
            >
              {t("Continue in My agent")}
              <ArrowUpRight />
            </button>
          )}
          <button type="button" onClick={openTarget} className={GHOST}>{t("Open task")}<ArrowUpRight /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-3 max-[600px]:px-4">
          <div className="flex max-w-[640px] flex-col">
            <h2 className="m-0 mb-7 text-heading font-semibold max-[600px]:mb-4 max-[600px]:text-lead">{data.title}</h2>
            <div className="flex flex-col gap-4">
              {data.events.map((event) => renderEvent(event))}
              {data.card && renderCard(data.card)}
            </div>
          </div>
        </div>
        {canSend && (
          <form className="mt-3 mr-10 mb-5 ml-20 flex h-11 max-w-[600px] shrink-0 items-center gap-2 rounded-xl border border-border pr-2 pl-3.5 shadow-[0_1px_2px_rgba(0,0,0,.04)] focus-within:border-border-strong max-[600px]:mx-3 max-[600px]:mb-3"
            onSubmit={(event) => { event.preventDefault(); void send(); }} data-inbox-composer={data.composer.mode}>
            <input ref={composer} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={t(data.composer.placeholder)} aria-label={t(data.composer.placeholder)}
              className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-faint" />
            <button type="submit" aria-label={t("Send")} disabled={!draft.trim() || busySet.has("send") || busySet.has("decide")} className="grid size-7 place-items-center rounded-lg bg-elevated text-muted [&>svg]:size-3.5"><CornerDownLeft /></button>
          </form>
        )}
      </div>
    );
  }

  function renderEvent(event: PaneEvent) {
    const who = event.actor === "You" ? t("You") : event.actor;
    if (event.kind === "line") {
      return (
        <div key={event.id} className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
          <Face face={event.face} size={28} />
          <div className="pt-1 text-small leading-[1.5] text-muted">
            <span className="font-medium text-text">{who}</span> {t(event.text)} {event.target && <span className="font-medium text-text">{event.target === "you" ? t("you") : event.target}</span>}
            <span className="ml-3 tabular-nums text-faint" suppressHydrationWarning>{paneTime(event.at, t)}</span>
          </div>
        </div>
      );
    }
    return (
      <div key={event.id} className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
        <Face face={event.face} size={28} />
        <div className="min-w-0">
          <div className="flex h-7 items-center gap-2 text-small">
            <span><span className="font-semibold">{who}</span> {t(event.verb)}</span>
            <span className="ml-0.5 text-meta tabular-nums text-faint" suppressHydrationWarning>{paneTime(event.at, t)}</span>
          </div>
          <div className="text-prose text-text [&_p]:m-0 [&_p+p]:mt-2.5"><Markdown source={event.body} prose /></div>
        </div>
      </div>
    );
  }

  function renderCard(card: PaneCard) {
    if (card.kind === "note") {
      return <div className="-mt-2 ml-10 flex items-center gap-2 text-small text-faint [&>svg]:size-3.5"><Info />{t(card.text)}</div>;
    }
    if (card.kind === "suggestion") {
      const busySug = busySet.has(`suggestion:${card.suggestionId}`);
      return (
        <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
          <Face face={card.face} size={28} />
          <div className="min-w-0">
            <div className="flex h-7 items-center gap-2 text-small">
              <span><span className="font-semibold">{t("My agent")}</span> {t("sent a private reminder")}</span>
              <span className="ml-0.5 text-meta tabular-nums text-faint" suppressHydrationWarning>{paneTime(card.at, t)}</span>
            </div>
            <div className="mt-2 overflow-hidden rounded-xl border border-border" data-inbox-card="suggestion">
              <div className="space-y-1.5 px-4 py-3.5 text-prose leading-[1.68]">
                <p className="m-0 font-medium text-text">{card.title}</p>
                {card.detail && <p className="m-0 whitespace-pre-wrap text-body text-muted">{card.detail}</p>}
                {card.because && <p className="m-0 text-meta text-faint">{card.because}</p>}
              </div>
              <div className="flex items-center gap-2 border-t border-border-soft bg-surface py-2.5 pr-3 pl-4">
                <span className="text-meta text-faint">{t("Read-only · Not posted to project")}</span>
                <span className="flex-1" />
                {card.status === "open" ? (
                  <>
                    <button type="button" onClick={() => void decideSuggestion("dismiss")} disabled={busySug} className={GHOST}>{t("Dismiss")}</button>
                    <button type="button" onClick={() => void decideSuggestion("start")} disabled={busySug} className={PRIMARY}><Check />{t("Let it do it")}</button>
                  </>
                ) : (
                  <span className="text-small text-faint">{t(card.status === "started" ? "Started" : "Dismissed")}</span>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (card.kind === "published") {
      return (
        <div className="ml-10 overflow-hidden rounded-xl border border-border" data-inbox-card="published">
          <div className="px-4 py-3.5 text-prose [&_p]:m-0 [&_p+p]:mt-2.5">{card.description.trim() ? <Markdown source={card.description} prose /> : <span className="text-faint">{t("No description.")}</span>}</div>
          <div className="flex items-center gap-2 border-t border-border-soft bg-surface py-2.5 pr-3 pl-4">
            <span className="text-meta text-faint">{t("Published by {name} through an agent · approving puts it in the pool", { name: card.publisherName })}</span>
            <span className="flex-1" />
            <button type="button" onClick={() => void requestChanges()} disabled={busySet.has("decide")} className={GHOST}>{t("Reject")}</button>
            <button type="button" onClick={() => void approve()} disabled={busySet.has("decide")} className={PRIMARY}><Check />{t("Approve")}</button>
          </div>
        </div>
      );
    }
    const head = card.kind === "review" ? t("finished · needs your review") : card.cards.length ? t("wants your approval") : t("asked for approval");
    return (
      <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
        <Face face={card.face} size={28} />
        <div className="min-w-0">
          <div className="flex h-7 items-center gap-2 text-small">
            <span><span className="font-semibold">{card.agentName === "My agent" ? t("My agent") : card.agentName}</span> {head}</span>
            <span className="ml-0.5 text-meta tabular-nums text-faint" suppressHydrationWarning>{paneTime(card.at, t)}</span>
          </div>
          {card.kind === "review" ? (
            <div className="mt-2 overflow-hidden rounded-xl border border-border" data-inbox-card="review">
              <div className="px-4 py-3.5 text-prose [&_p]:m-0 [&_p+p]:mt-2.5">{card.body.trim() ? <Markdown source={card.body} prose /> : <span className="text-faint">{t("The run left no reply.")}</span>}</div>
              <div className="flex items-center gap-2 border-t border-border-soft bg-surface py-2.5 pr-3 pl-4">
                <span className="text-meta tabular-nums text-faint">
                  {[t("Ran {n} min", { n: card.minutes }), card.managerName ? t("managed by {name}", { name: card.managerName === "you" ? t("you") : card.managerName }) : null, t("approving sets Done")].filter(Boolean).join(" · ")}
                </span>
                <span className="flex-1" />
                {card.canReview ? (
                  <>
                    <button type="button" onClick={() => void requestChanges()} disabled={busySet.has("decide")} className={GHOST}>{t("Request changes")}</button>
                    <button type="button" onClick={() => void approve()} disabled={busySet.has("decide")} className={PRIMARY}><Check />{t("Approve")}</button>
                  </>
                ) : <span className="text-small text-faint">{t("Decided")}</span>}
              </div>
            </div>
          ) : empty && view === "all" && show === "everything" && !initialQuery ? (
        <>
          <div className="border-b border-border">{tabs}</div>
          <div className="flex flex-1 flex-col items-center pt-[176px] text-center max-[600px]:px-6 max-[600px]:pt-16" data-inbox-all-empty>
            <OtterMark className="mb-4 size-[72px] opacity-90" />
            <p className="m-0 mb-1.5 text-lead font-semibold">{t("No notifications yet")}</p>
            <p className="m-0 max-w-[360px] text-body leading-[1.6] text-muted">{t("Mentions, assignments, reviews, and agent updates will show up here.")}</p>
          </div>
        </>
      ) : (
            <div className="mt-2 overflow-hidden rounded-xl border border-border" data-inbox-card="approval">
              {card.cards.length === 0 && <div className="px-4 py-3.5 text-body leading-[1.7] text-faint">{t("Nothing is waiting any more: the request was answered or timed out.")}</div>}
              {card.cards.map((request) => (
                <div key={request.requestId}>
                  <div className="px-4 py-3.5 text-body leading-[1.7]">
                    {request.message}
                    {request.description ? <div className="mt-1 text-small text-muted">{request.description}</div> : null}
                    {request.params !== undefined && (
                      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-bg p-2 font-mono text-caption text-muted">
                        {JSON.stringify(request.params, null, 2)}
                      </pre>
                    )}
                  </div>
                  <div className="flex items-center gap-2 border-t border-border bg-surface py-2.5 pr-3 pl-4">
                    <span className="font-mono text-meta text-faint">{request.tool}</span>
                    <span className="flex-1" />
                    <button type="button" onClick={() => void answer(request.requestId, false)} disabled={busySet.has(`answer:${request.requestId}`)} className={GHOST}>{t("Deny")}</button>
                    <button type="button" onClick={() => void answer(request.requestId, true)} disabled={busySet.has(`answer:${request.requestId}`)} className={PRIMARY}><Check />{t("Allow")}</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
}

// The server's rows, in the order already on screen, plus the rows read here that the server no
// longer lists. Rows the server added go on top, where it puts them.
function keepReadRows(shown: NotificationRow[], server: NotificationRow[], kept: Set<string>): NotificationRow[] {
  if (kept.size === 0) return server;
  const fresh = new Map(server.map((row) => [row.id, row]));
  const seen = new Set(shown.map((row) => row.id));
  const merged: NotificationRow[] = server.filter((row) => !seen.has(row.id));
  for (const row of shown) {
    const next = fresh.get(row.id);
    if (next) merged.push(next);
    else if (kept.has(row.id)) merged.push(row);
  }
  return merged;
}
