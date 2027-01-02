"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Flag,
  Link2,
  MessageSquare,
  Package,
  Pin,
  RotateCcw,
  X,
} from "lucide-react";
import { loadActivityAction } from "@/app/activity-actions";
import { restoreDocEditAction } from "@/app/actions";
import { getOverviewDocEditDiffAction } from "@/app/project-overview-actions";
import { DocDiffRendered } from "@/components/doc-diff-rendered";
import { StatusIcon } from "@/components/icons";
import { useLocale, useT } from "@/components/i18n-context";
import { actorName, eventText } from "@/components/issue-panel/format";
import { AssigneeAvatar } from "@/components/issue-table";
import { useLiveTick } from "@/components/live-refresh";
import { HEALTH_DOT } from "@/components/project-latest-update";
import { AgentFace } from "@/components/team-view";
import { useUI } from "@/components/ui-context";
import { STATUS_META, type Status } from "@/lib/constants";
import { timeAgo } from "@/lib/format";
import type { ActivityActorKind, WorkspaceActivityItem } from "@/lib/activity";
import type { OverviewDocEdit } from "@/lib/issues";
import type { ProjectTab } from "@/components/project-header";
import { PROJECT_HEALTH, PROJECT_PHASES, PROJECT_URGENCIES, type ProjectHealth } from "@/lib/project-overview-details";

type DrawerTab = "activity" | "revisions";

const isStatus = (value: unknown): value is Status => typeof value === "string" && value in STATUS_META;

function firstName(name: string) {
  return name.split(/\s+/)[0] || name;
}

function stripMarkdownExcerpt(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)?/g, "$1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/`/g, "")
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|(?:>[ \t]?)+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+\.[ \t]+)/gm, "")
    .replace(/^[ \t]*(?:---+|\*\*\*+|___+)[ \t]*$/gm, "")
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "$1")
    .replace(/(^|[^\w])__(?=\S)(.+?)(?<=\S)__(?!\w)/g, "$1$2")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
    .replace(/(^|[^\w])\*([^*\n]+)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1$2")
    .replace(/\*\*|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dayLabel(iso: string, locale: "en" | "zh", t: ReturnType<typeof useT>): string {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, today)) return t("Today");
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(date, yesterday)) return t("Yesterday");
  return date.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

function clock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function propertyValueText(property: unknown, value: unknown, t: ReturnType<typeof useT>): string {
  if (value === null || value === undefined || value === "") return t("Cleared");
  if (property === "status" && typeof value === "string" && Object.hasOwn(PROJECT_PHASES, value)) {
    return t(PROJECT_PHASES[value as keyof typeof PROJECT_PHASES]);
  }
  if (property === "priority" && typeof value === "string" && Object.hasOwn(PROJECT_URGENCIES, value)) {
    return t(PROJECT_URGENCIES[value as keyof typeof PROJECT_URGENCIES]);
  }
  return String(value);
}

function propertyNameText(property: unknown, t: ReturnType<typeof useT>): string {
  if (property === "status") return t("status");
  if (property === "priority") return t("priority");
  if (property === "targetDate") return t("target date");
  return String(property ?? "");
}

export function ProjectActivityDrawer({
  workspaceId,
  projectId,
  viewerId,
  canViewOverview,
  canEditOverview,
  edits,
  onSelectTab,
  onRevealEdit,
  onRestoredDoc,
  onClose,
}: {
  workspaceId: string;
  projectId: string;
  viewerId: string;
  canViewOverview: boolean;
  canEditOverview: boolean;
  edits: OverviewDocEdit[];
  onSelectTab: (tab: ProjectTab) => void;
  onRevealEdit?: (edit: OverviewDocEdit) => void;
  onRestoredDoc?: (doc: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { openIssue, openPage, toast } = useUI();
  const liveTick = useLiveTick();

  const [tab, setTab] = useState<DrawerTab>("activity");
  const [kind, setKind] = useState<ActivityActorKind>("all");
  const [items, setItems] = useState<WorkspaceActivityItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Overview revision diff state (loaded lazily on expand).
  const [selectedEditId, setSelectedEditId] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Record<string, { before: string; after: string } | "loading" | "error">>({});
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const loadFeed = useCallback(
    async (nextKind: ActivityActorKind, silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await loadActivityAction(workspaceId, { projectId, kind: nextKind });
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setItems(res.data.items);
        setNextCursor(res.data.nextCursor);
        setError(null);
      } catch {
        setError(t("Could not load activity. Retry."));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [workspaceId, projectId, t]
  );

  useEffect(() => {
    void loadFeed(kind, false);
  }, [kind, loadFeed]);

  useEffect(() => {
    if (liveTick > 0 && !nextCursor && tab === "activity") {
      void loadFeed(kind, true);
    }
  }, [liveTick, nextCursor, tab, kind, loadFeed]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await loadActivityAction(workspaceId, { projectId, kind, cursor: nextCursor });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const seen = new Set(items.map((item) => item.id));
      setItems((prev) => [...prev, ...res.data.items.filter((item) => !seen.has(item.id))]);
      setNextCursor(res.data.nextCursor);
    } finally {
      setLoadingMore(false);
    }
  }

  async function toggleEdit(editId: string) {
    if (selectedEditId === editId) {
      setSelectedEditId(null);
      setConfirmRestoreId(null);
      return;
    }
    setSelectedEditId(editId);
    setConfirmRestoreId(null);
    if (diffs[editId] && diffs[editId] !== "error") return;
    setDiffs((prev) => ({ ...prev, [editId]: "loading" }));
    const res = await getOverviewDocEditDiffAction(workspaceId, projectId, editId);
    if (res.ok) {
      setDiffs((prev) => ({ ...prev, [editId]: res.data }));
    } else {
      setDiffs((prev) => ({ ...prev, [editId]: "error" }));
    }
  }

  async function restoreEdit(edit: OverviewDocEdit) {
    if (restoringId) return;
    setRestoringId(edit.id);
    const res = await restoreDocEditAction(workspaceId, projectId, edit.id);
    setRestoringId(null);
    setConfirmRestoreId(null);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    onRestoredDoc?.(res.data.doc);
    toast(t("Restored previous overview version"));
  }

  const who = (item: WorkspaceActivityItem): string => {
    if (item.actor) return item.actor.id === viewerId ? t("You") : item.actor.displayName;
    if (item.agentOwnerId === viewerId) return t("My agent");
    if (item.agentOwner) return t("{name}’s agent", { name: firstName(item.agentOwner) });
    return actorName({ actor: null, agentActor: item.agentActor, agentOwner: null }, t);
  };

  const face = (item: WorkspaceActivityItem) =>
    item.actor ? (
      <AssigneeAvatar displayName={item.actor.displayName} avatar={item.actor.avatar} size={24} />
    ) : item.agentActor ? (
      <AgentFace size={24} />
    ) : (
      <span className="grid size-6 place-items-center rounded-full bg-elevated text-faint">
        <Activity size={13} />
      </span>
    );

  const objectLink = (item: WorkspaceActivityItem): ReactNode => {
    const title = item.title || t("Deleted item");
    if (item.objectType === "task") {
      return (
        <button
          type="button"
          onClick={() => openIssue(item.objectId, typeof item.data.commentId === "string" ? item.data.commentId : undefined)}
          className="inline-flex max-w-full items-center gap-1 align-baseline font-medium text-text hover:underline"
        >
          {isStatus(item.status) && <StatusIcon status={item.status} size={12} />}
          {item.identifier && <span className="font-mono text-caption tabular-nums whitespace-nowrap text-faint">{item.identifier}</span>}
          <span className="truncate">{title}</span>
        </button>
      );
    }
    if (item.objectType === "document") {
      return (
        <button
          type="button"
          onClick={() => openPage(item.objectId, typeof item.data.commentId === "string" ? item.data.commentId : undefined)}
          className="inline-flex max-w-full items-center gap-1 align-baseline font-medium text-text hover:underline"
        >
          <FileText size={12} className="shrink-0 text-muted" aria-hidden />
          <span className="truncate">{title}</span>
        </button>
      );
    }
    return <span className="font-medium text-text">{title}</span>;
  };

  const describe = (item: WorkspaceActivityItem): { text: ReactNode; extra?: ReactNode } => {
    const data = item.data;
    const obj = objectLink(item);
    switch (item.type) {
      case "board_posted":
      case "board_replied":
        return {
          text: (
            <>
              {t(item.type === "board_replied" ? "replied on the" : "posted on the")}{" "}
              <button
                type="button"
                onClick={() => onSelectTab("board")}
                className="inline-flex items-center gap-1 font-medium text-text hover:underline"
              >
                <MessageSquare size={12} className="text-muted" aria-hidden />
                {t("Message board")}
              </button>
            </>
          ),
          extra: item.quote ? <QuotePreview text={item.quote} /> : undefined,
        };
      case "board_pinned":
        return {
          text: (
            <>
              {t("pinned a message on the")}{" "}
              <button
                type="button"
                onClick={() => onSelectTab("board")}
                className="inline-flex items-center gap-1 font-medium text-text hover:underline"
              >
                <Pin size={12} className="text-muted" aria-hidden />
                {t("Message board")}
              </button>
            </>
          ),
          extra: item.quote ? <QuotePreview text={item.quote} /> : undefined,
        };
      case "project_update_posted": {
        const health = typeof data.health === "string" && Object.hasOwn(PROJECT_HEALTH, data.health)
          ? (data.health as ProjectHealth)
          : null;
        return {
          text: (
            <>
              {t("posted a project update")}
              {health && (
                <span className="ml-1.5 inline-flex items-center gap-1 text-caption text-muted">
                  <i aria-hidden className="inline-block size-1.5 rounded-full" style={{ background: HEALTH_DOT[health] }} />
                  {t(PROJECT_HEALTH[health])}
                </span>
              )}
            </>
          ),
          extra: item.quote ? <QuotePreview text={item.quote} /> : undefined,
        };
      }
      case "project_property_changed":
        return {
          text: (
            <>
              {t("updated {field}", { field: propertyNameText(data.property, t) })}{" "}
              <span className="font-medium text-text">{propertyValueText(data.property, data.to, t)}</span>
            </>
          ),
        };
      case "overview_edited":
        return {
          text: (
            <>
              {t("edited the")}{" "}
              <button
                type="button"
                onClick={() => {
                  if (canViewOverview) setTab("revisions");
                  else onSelectTab("overview");
                }}
                className="font-medium text-text hover:underline"
              >
                {t("Overview")}
              </button>
            </>
          ),
        };
      case "artifact_published": {
        const name = typeof data.title === "string" && data.title ? data.title : t("File");
        const url = typeof data.url === "string" ? data.url : null;
        return {
          text: (
            <>
              {t("uploaded")}{" "}
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full items-center gap-1 font-medium text-text hover:underline"
                >
                  <Package size={12} className="shrink-0 text-muted" aria-hidden />
                  <span className="truncate">{name}</span>
                </a>
              ) : (
                <span className="font-medium text-text">{name}</span>
              )}
            </>
          ),
        };
      }
      case "resource_added": {
        const name = typeof data.title === "string" && data.title ? data.title : t("Link");
        const url = typeof data.url === "string" ? data.url : null;
        return {
          text: (
            <>
              {t("added link")}{" "}
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full items-center gap-1 font-medium text-text hover:underline"
                >
                  <Link2 size={12} className="shrink-0 text-muted" aria-hidden />
                  <span className="truncate">{name}</span>
                </a>
              ) : (
                <span className="font-medium text-text">{name}</span>
              )}
            </>
          ),
        };
      }
      case "milestone_created":
      case "milestone_updated": {
        const name = typeof data.title === "string" && data.title ? data.title : t("Milestone");
        return {
          text: (
            <>
              {t(item.type === "milestone_created" ? "created milestone" : "updated milestone")}{" "}
              <button
                type="button"
                onClick={() => onSelectTab("timeline")}
                className="inline-flex items-center gap-1 font-medium text-text hover:underline"
              >
                <Flag size={12} className="text-muted" aria-hidden />
                {name}
              </button>
            </>
          ),
        };
      }
      case "agent_review_requested": {
        const reviewer =
          item.reviewer && item.agentOwnerId !== item.reviewer.id
            ? item.reviewer.id === viewerId
              ? t("you")
              : firstName(item.reviewer.displayName)
            : null;
        const minutes = typeof data.minutes === "number" ? data.minutes : null;
        return {
          text: (
            <>
              {t("finished")} {obj}
              {reviewer && <> {t("and asked {name} for review", { name: reviewer })}</>}
            </>
          ),
          extra:
            minutes !== null ? (
              <div className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-caption tabular-nums text-faint">
                <Clock size={11} />
                {minutes === 1 ? t("1 min") : t("{n} min", { n: minutes })}
              </div>
            ) : undefined,
        };
      }
      case "commented":
      case "page_commented":
      case "project_commented":
        return {
          text: (
            <>
              {t("commented on")} {obj}
            </>
          ),
          extra: item.quote ? <QuotePreview text={item.quote} /> : undefined,
        };
      case "status_changed":
        return {
          text: (
            <>
              {t("changed the status of")} {obj}
            </>
          ),
          extra:
            isStatus(data.from) && isStatus(data.to) ? (
              <div className="mt-1 flex items-center gap-1.5 text-caption text-muted">
                <StatusIcon status={data.from} size={11} />
                {t(STATUS_META[data.from].label)}
                <ArrowRight size={11} className="text-faint" aria-hidden />
                <StatusIcon status={data.to} size={11} />
                {t(STATUS_META[data.to].label)}
              </div>
            ) : undefined,
        };
      case "created":
      case "page_created":
      case "project_created":
        return {
          text: (
            <>
              {t("created")} {obj}
            </>
          ),
        };
      case "page_edited":
        return {
          text: (
            <>
              {t("edited")} {obj}
            </>
          ),
        };
      case "page_renamed":
      case "project_renamed":
        return {
          text: (
            <>
              {t("renamed")} {obj}
            </>
          ),
        };
      case "project_updated":
        return {
          text: (
            <>
              {t("updated")} {obj}
            </>
          ),
        };
      case "page_shared":
        return {
          text: (
            <>
              {t("shared")} {obj}
            </>
          ),
        };
      case "page_private":
        return {
          text: (
            <>
              {t("made")} {obj} {t("private")}
            </>
          ),
        };
      case "page_comment_resolved":
        return {
          text: (
            <>
              {t("resolved a comment on")} {obj}
            </>
          ),
        };
      case "page_comment_reopened":
        return {
          text: (
            <>
              {t("reopened a comment on")} {obj}
            </>
          ),
        };
      default: {
        const phrase =
          item.objectType === "task"
            ? eventText(
                {
                  id: item.id,
                  issueId: item.issueId ?? "",
                  type: item.type,
                  data,
                  actor: null,
                  agentActor: item.agentActor,
                  agentOwner: item.agentOwner,
                  createdAt: item.createdAt,
                },
                t,
                locale
              )
            : null;
        return {
          text: (
            <>
              {phrase ?? item.type.replaceAll("_", " ")} · {obj}
            </>
          ),
        };
      }
    }
  };

  const groups = useMemo(() => {
    const out: { key: string; items: WorkspaceActivityItem[] }[] = [];
    for (const item of items) {
      const k = dayKey(item.createdAt);
      const last = out.at(-1);
      if (last && last.key === k) last.items.push(item);
      else out.push({ key: k, items: [item] });
    }
    return out;
  }, [items]);

  return (
    <aside
      data-project-activity
      className="flex h-full w-full shrink-0 flex-col border-l border-border bg-bg @min-[800px]:w-[420px]"
    >
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-3">
        {canViewOverview ? (
          <nav className="flex items-center gap-0.5" aria-label={t("Project activity views")}>
            <button
              type="button"
              onClick={() => setTab("activity")}
              className={`h-[26px] rounded-md px-2 text-small transition-colors ${
                tab === "activity" ? "bg-elevated font-medium text-text" : "text-muted hover:bg-active hover:text-text"
              }`}
            >
              {t("Activity")}
            </button>
            <button
              type="button"
              onClick={() => setTab("revisions")}
              className={`h-[26px] rounded-md px-2 text-small transition-colors ${
                tab === "revisions" ? "bg-elevated font-medium text-text" : "text-muted hover:bg-active hover:text-text"
              }`}
            >
              {t("Overview edits")}
            </button>
          </nav>
        ) : (
          <h2 className="px-1 text-body font-semibold text-text">{t("Project activity")}</h2>
        )}
        <button
          type="button"
          aria-label={t("Close")}
          onClick={onClose}
          className="ml-auto rounded-md p-1 text-faint transition-colors hover:bg-elevated hover:text-text"
        >
          <X size={14} aria-hidden />
        </button>
      </header>

      {tab === "activity" ? (
        <>
          <div className="flex shrink-0 items-center gap-1 border-b border-border-soft px-3 py-2">
            {(
              [
                ["all", "All"],
                ["people", "Members"],
                ["agents", "Agents"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setKind(value)}
                className={`h-6 rounded-md px-2 text-caption transition-colors ${
                  kind === value ? "bg-elevated font-medium text-text" : "text-muted hover:bg-active hover:text-text"
                }`}
              >
                {t(label)}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-2">
            {error && (
              <p role="alert" className="py-2 text-small text-danger">
                {t(error)}{" "}
                <button type="button" onClick={() => void loadFeed(kind, false)} className="underline">
                  {t("Retry")}
                </button>
              </p>
            )}
            {loading && items.length === 0 && (
              <p className="py-6 text-small text-faint">{t("Loading…")}</p>
            )}
            {!loading && items.length === 0 && !error && (
              <p className="py-8 text-small text-faint">
                {t("No activity in this project yet. Task changes, board posts, documents, updates and agent work will show up here.")}
              </p>
            )}
            {groups.map((group) => (
              <section key={group.key} className="mt-5 first:mt-1">
                <h3 className="mb-0.5 text-caption font-medium tabular-nums text-faint">
                  {dayLabel(group.items[0].createdAt, locale, t)}
                </h3>
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const { text, extra } = describe(item);
                    return (
                      <li
                        key={item.id}
                        data-project-activity-row={item.type}
                        className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-start gap-2.5 rounded-lg py-1.5"
                      >
                        <span className="mt-0.5">{face(item)}</span>
                        <div className="min-w-0 text-pretty text-small text-muted">
                          <span className="font-medium text-text">{who(item)}</span> {text}
                          {extra}
                        </div>
                        <span suppressHydrationWarning className="pt-0.5 text-caption tabular-nums text-faint">
                          {clock(item.createdAt)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            {nextCursor && (
              <div className="mt-3 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                  className="rounded-lg px-3 py-1.5 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-50"
                >
                  {loadingMore ? t("Loading…") : t("Show older")}
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-6 pt-2" data-overview-revisions>
          {edits.length === 0 ? (
            <p className="px-1 py-8 text-small text-faint">
              {t("No overview revisions yet. Edits to the project overview will appear here.")}
            </p>
          ) : (
            <ul className="space-y-1">
              {edits.map((edit) => {
                const expanded = selectedEditId === edit.id;
                const diffState = diffs[edit.id];
                const author = edit.author?.displayName ?? t("Unknown");
                const summary =
                  (edit.summary ? stripMarkdownExcerpt(edit.summary) : "") ||
                  (edit.added === 0 && edit.removed === 0
                    ? t("Adjusted layout or formatting")
                    : edit.added > 0 && edit.removed === 0
                      ? t("Added {n} lines", { n: String(edit.added) })
                      : edit.removed > 0 && edit.added === 0
                        ? t("Removed {n} lines", { n: String(edit.removed) })
                        : t("Updated overview text"));
                return (
                  <li key={edit.id}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => void toggleEdit(edit.id)}
                      className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${
                        expanded ? "bg-surface" : "hover:bg-surface/70"
                      }`}
                    >
                      <span className="mt-0.5 shrink-0">
                        <AssigneeAvatar displayName={author} avatar={edit.author?.avatar ?? null} size={22} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-small font-medium text-text">{author}</span>
                          <span suppressHydrationWarning className="shrink-0 text-caption tabular-nums text-faint">
                            {timeAgo(edit.createdAt, locale)}
                          </span>
                          <span className="ml-auto shrink-0 text-faint">
                            {expanded ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-meta tabular-nums text-muted">{summary}</span>
                      </span>
                    </button>

                    {expanded && (
                      <div className="mt-1.5 px-2 pb-1">
                        <div className="max-h-[280px] overflow-y-auto overscroll-contain rounded-lg bg-surface/60 px-3 py-2 text-small">
                          {diffState === "loading" && (
                            <p className="text-caption text-faint">{t("Loading changes…")}</p>
                          )}
                          {diffState === "error" && (
                            <p className="text-caption text-danger">{t("Could not load changes.")}</p>
                          )}
                          {diffState && typeof diffState === "object" && (
                            <DocDiffRendered before={diffState.before} after={diffState.after} />
                          )}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {edit.addedLines.length > 0 && onRevealEdit && (
                            <button
                              type="button"
                              onClick={() => onRevealEdit(edit)}
                              className="rounded-md px-2 py-1 text-caption text-muted transition-colors hover:bg-elevated hover:text-text"
                            >
                              {t("Go to change")}
                            </button>
                          )}
                          {canEditOverview && (
                            confirmRestoreId === edit.id ? (
                              <>
                                <button
                                  type="button"
                                  disabled={restoringId === edit.id}
                                  onClick={() => void restoreEdit(edit)}
                                  className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-caption font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                                >
                                  {restoringId === edit.id ? t("Restoring…") : t("Confirm restore")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreId(null)}
                                  className="rounded-md px-2 py-1 text-caption text-muted hover:bg-elevated hover:text-text"
                                >
                                  {t("Cancel")}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRestoreId(edit.id)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-caption text-muted transition-colors hover:bg-elevated hover:text-text"
                              >
                                <RotateCcw size={11} aria-hidden />
                                {t("Restore this version")}
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </aside>
  );
}

function QuotePreview({ text }: { text: string }) {
  const clean = stripMarkdownExcerpt(text);
  if (!clean) return null;
  return (
    <div className="mt-1 line-clamp-2 border-l-2 border-border pl-2 text-pretty text-meta text-faint">
      {clean}
    </div>
  );
}
