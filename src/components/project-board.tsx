"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  FileText,
  MessageSquare,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Send,
  Trash2,
  X,
} from "lucide-react";
import {
  deleteBoardMessageAction,
  editBoardMessageAction,
  listBoardMessagesAction,
  postBoardMessageAction,
  toggleBoardReactionAction,
  togglePinBoardMessageAction,
} from "@/app/project-board-actions";
import { AssigneeAvatar } from "@/components/issue-table";
import { Markdown } from "@/components/markdown";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import { AgentFace } from "@/components/team-view";
import { ReactionBar, ReactionPickerTrigger } from "@/components/ui/reaction-bar";
import { SidePanel } from "@/components/ui/side-panel";
import { useLiveTick } from "@/components/live-refresh";
import { useLocale, useT } from "@/components/i18n-context";
import { activityTime } from "@/lib/format";
import type { IssueWithLabels, Member } from "@/lib/issues";
import type { BoardAttachment, BoardMessage, ProjectBoardView } from "@/lib/project-board";
import { uploadPageFile } from "@/lib/upload-client";

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

function stripMarkdownSummary(text: string): string {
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

function formatDayLabel(day: string, locale: string): string {
  const today = new Date().toISOString().slice(0, 10);
  if (day === today) return locale === "zh" ? "今天" : "Today";
  const d = new Date(`${day}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return day;
  return d.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    weekday: "short",
  });
}

export type BoardAgentMention = {
  id: string;
  name: string;
  engine: string;
};

export function ProjectBoard({
  workspaceId,
  projectId,
  projectKey,
  projectName,
  initialView,
  members,
  agents = [],
  issues,
  currentUserId,
  canComment = true,
  canManage = false,
  paused = false,
  onOpenTask,
}: {
  workspaceId: string;
  projectId: string;
  projectKey: string;
  projectName: string;
  initialView: ProjectBoardView;
  members: Member[];
  agents?: BoardAgentMention[];
  issues: IssueWithLabels[];
  currentUserId: string;
  canComment?: boolean;
  canManage?: boolean;
  paused?: boolean;
  onOpenTask?: (issueId: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const liveTick = useLiveTick();
  const [view, setView] = useState<ProjectBoardView>(initialView);
  const [pinnedOpen, setPinnedOpen] = useState(true);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [alsoToMain, setAlsoToMain] = useState(false);
  const [attachments, setAttachments] = useState<BoardAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isCompact, setIsCompact] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<{ kind: "@" | "#"; query: string; start: number } | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 720px)");
    const update = () => setIsCompact(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    if (!body) {
      el.style.height = "";
      el.style.overflowY = "hidden";
      return;
    }
    el.style.height = "auto";
    const max = 160;
    const next = Math.min(el.scrollHeight, max);
    el.style.height = `${Math.max(32, next)}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  }, [body, isCompact]);

  const fullPlaceholder = t("Message #{key} board… Type @ to mention or # to link a task", { key: projectKey }).replace(/\.{4,}/g, "…");
  const compactPlaceholder = fullPlaceholder.includes("…")
    ? fullPlaceholder.slice(0, fullPlaceholder.indexOf("…") + 1)
    : fullPlaceholder;

  const refresh = useCallback(async () => {
    const res = await listBoardMessagesAction(workspaceId, projectId);
    if (res.ok) setView(res.data);
  }, [workspaceId, projectId]);

  useEffect(() => {
    if (liveTick > 0) void refresh();
  }, [liveTick, refresh]);

  const issueByRef = useMemo(() => {
    const map = new Map<string, IssueWithLabels>();
    for (const issue of issues) {
      map.set(issue.identifier.toUpperCase(), issue);
    }
    return map;
  }, [issues]);

  const activeThreadRoot = useMemo(() => {
    if (!activeThreadId) return null;
    return view.messages.find((m) => m.id === activeThreadId) ?? null;
  }, [activeThreadId, view.messages]);

  const activeThreadReplies = useMemo(() => {
    if (!activeThreadId) return [];
    return view.repliesByParent[activeThreadId] ?? [];
  }, [activeThreadId, view.repliesByParent]);

  const mentionSuggestions = useMemo(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.toLowerCase();
    if (mentionQuery.kind === "@") {
      const memberItems = members
        .filter((m) => !q || m.displayName.toLowerCase().includes(q) || m.username.toLowerCase().includes(q))
        .slice(0, 5)
        .map((m) => ({
          id: `member:${m.id}`,
          insert: `@${m.username} `,
          label: m.displayName,
          sub: `@${m.username}`,
        }));
      const agentItems = agents
        .filter((a) => !q || a.name.toLowerCase().includes(q))
        .slice(0, 4)
        .map((a) => ({
          id: `agent:${a.id}`,
          insert: `@${a.name} `,
          label: a.name,
          sub: t("Shared agent"),
        }));
      return [...memberItems, ...agentItems].slice(0, 7);
    }
    return issues
      .filter((i) => !q || i.identifier.toLowerCase().includes(q) || i.title.toLowerCase().includes(q))
      .slice(0, 6)
      .map((i) => ({
        id: i.id,
        insert: `#${i.identifier} `,
        label: i.identifier,
        sub: i.title,
      }));
  }, [mentionQuery, members, agents, issues, t]);

  function detectTrigger(text: string, caretPos: number) {
    const slice = text.slice(0, caretPos);
    const match = /(?:^|\s)([@#])([\p{L}\p{N}_.:-]{0,30})$/u.exec(slice);
    if (!match) {
      setMentionQuery(null);
      return;
    }
    setMentionQuery({
      kind: match[1] as "@" | "#",
      query: match[2],
      start: caretPos - match[2].length - 1,
    });
  }

  function applySuggestion(insert: string) {
    if (!mentionQuery) return;
    const caretPos = composerRef.current?.selectionStart ?? body.length;
    const next = `${body.slice(0, mentionQuery.start)}${insert}${body.slice(caretPos)}`;
    setBody(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      const pos = mentionQuery.start + insert.length;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  }

  async function handleAttachFiles(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files).slice(0, 5)) {
        const uploaded = await uploadPageFile(workspaceId, `board:${projectId}`, file);
        setAttachments((prev) => [
          ...prev,
          { id: uploaded.id, name: file.name, url: uploaded.url, size: file.size, mime: file.type },
        ]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function sendMain() {
    if (busy || uploading || (!body.trim() && attachments.length === 0)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await postBoardMessageAction(workspaceId, projectId, { body, attachments });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setView(res.data);
      setBody("");
      setAttachments([]);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      });
    } finally {
      setBusy(false);
    }
  }

  async function sendReply() {
    if (!activeThreadId || busy || !replyBody.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await postBoardMessageAction(workspaceId, projectId, {
        body: replyBody,
        parentId: activeThreadId,
        alsoToMain,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setView(res.data);
      setReplyBody("");
      setAlsoToMain(false);
    } finally {
      setBusy(false);
    }
  }

  async function mutate(fn: () => Promise<{ ok: true; data: ProjectBoardView } | { ok: false; error: string }>) {
    setError(null);
    const res = await fn();
    if (res.ok) setView(res.data);
    else setError(res.error);
  }

  function renderTaskChips(text: string) {
    const refs = [...new Set([...text.matchAll(/#([A-Z][A-Z0-9]+-\d+)/gi)].map((m) => m[1].toUpperCase()))];
    const matched = refs.map((ref) => issueByRef.get(ref)).filter((i): i is IssueWithLabels => Boolean(i));
    if (matched.length === 0) return null;
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {matched.map((issue) => (
          <button
            key={issue.id}
            type="button"
            onClick={() => onOpenTask?.(issue.id)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-surface px-2 py-0.5 text-caption text-muted transition-colors hover:bg-elevated hover:text-text"
          >
            <span className="font-mono font-medium tabular-nums whitespace-nowrap text-text">{issue.identifier}</span>
            <span className="max-w-[220px] truncate">{issue.title}</span>
          </button>
        ))}
      </div>
    );
  }

  function renderMessage(msg: BoardMessage, inThread = false) {
    const isAuthor = msg.author.id === currentUserId && !msg.author.isAgent;
    const isEditing = editing?.id === msg.id;

    return (
      <article
        key={msg.id}
        data-board-message={msg.id}
        className="group relative flex items-start gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-surface/75"
      >
        <div className="mt-0.5 shrink-0">
          {msg.author.isAgent ? (
            <AgentFace size={28} />
          ) : (
            <AssigneeAvatar displayName={msg.author.name} avatar={msg.author.avatar} size={28} />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-small font-semibold text-text">{msg.author.name}</span>
            {msg.author.isAgent && (
              <span className="rounded-full bg-reaction-mine px-1.5 py-px text-caption font-medium text-reaction-mine-text">
                {t("Agent")}
              </span>
            )}
            {msg.pinnedAt && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-surface px-1.5 py-px text-caption text-muted">
                <Pin size={10} aria-hidden />
                {t("Pinned")}
              </span>
            )}
            <span suppressHydrationWarning className="text-caption tabular-nums text-faint">
              {activityTime(msg.createdAt, locale)}
            </span>
            {msg.editedAt && <span className="text-caption text-faint">{t("edited")}</span>}
          </div>

          {!inThread && msg.parentPreview && msg.alsoToMain && (
            <button
              type="button"
              onClick={() => setActiveThreadId(msg.parentPreview!.id)}
              className="mt-0.5 inline-flex max-w-full items-center gap-1 text-caption text-faint hover:text-text"
            >
              <CornerDownRight size={11} className="shrink-0" aria-hidden />
              <span className="truncate">
                {t("Replied to {name}", { name: msg.parentPreview.authorName })}: {stripMarkdownSummary(msg.parentPreview.body)}
              </span>
            </button>
          )}

          {isEditing ? (
            <div className="mt-1 space-y-1.5">
              <textarea
                value={editing.body}
                onChange={(e) => setEditing({ id: msg.id, body: e.target.value })}
                rows={2}
                className="w-full rounded-lg border border-border bg-bg p-2 text-body text-text focus:border-border-strong focus:outline-none"
              />
              <div className="flex items-center gap-2 text-caption">
                <button
                  type="button"
                  onClick={() => {
                    void mutate(() => editBoardMessageAction(workspaceId, projectId, msg.id, editing.body)).then(() =>
                      setEditing(null)
                    );
                  }}
                  className="rounded-md bg-accent px-2.5 py-1 font-medium text-white hover:bg-accent-hover"
                >
                  {t("Save")}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-md px-2 py-1 text-muted hover:bg-elevated"
                >
                  {t("Cancel")}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-0.5 max-w-[680px] text-pretty text-prose text-text [&_p]:my-0.5">
              <Markdown source={msg.body} prose />
            </div>
          )}

          {renderTaskChips(msg.body)}

          {msg.attachments.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {msg.attachments.map((att) => (
                <a
                  key={att.id}
                  href={att.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg px-2.5 py-1 text-caption text-muted transition-colors hover:bg-surface hover:text-text"
                >
                  <FileText size={12} aria-hidden />
                  <span className="max-w-[200px] truncate">{att.name}</span>
                </a>
              ))}
            </div>
          )}

          <ReactionBar
            reactions={msg.reactions}
            compact={inThread}
            disabled={!canComment}
            summaryTestId={`board-reaction-summary-${msg.id}`}
            onToggle={(emoji) => void mutate(() => toggleBoardReactionAction(workspaceId, projectId, msg.id, emoji))}
          />

          {(() => {
            const hasThreadPill = !inThread && msg.replyCount > 0 && !msg.parentId;
            const showMobileReact = !isEditing && canComment && msg.reactions.length === 0;
            const showMobileReply = !isEditing && !inThread && !msg.parentId && canComment && !hasThreadPill;
            const showMobileMore = !isEditing && (canManage || isAuthor);
            const hasMobileActions = showMobileReact || showMobileReply || showMobileMore;
            if (!hasThreadPill && !hasMobileActions) return null;
            return (
              <div className={`mt-1.5 flex-wrap items-center gap-1 ${hasThreadPill ? "flex" : "hidden max-[600px]:flex [@media(hover:none)]:flex"}`}>
                {hasThreadPill && (
                  <button
                    type="button"
                    data-board-thread-trigger={msg.id}
                    onClick={() => setActiveThreadId(msg.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-caption font-medium tabular-nums text-reaction-mine-text transition-colors hover:bg-reaction-mine"
                  >
                    <MessageSquare size={12} aria-hidden />
                    <span className="tabular-nums">{t("{count} replies", { count: String(msg.replyCount) })}</span>
                    {msg.lastReplyAt && (
                      <span className="font-normal tabular-nums text-faint">· {activityTime(msg.lastReplyAt, locale)}</span>
                    )}
                    <ChevronRight size={12} aria-hidden />
                  </button>
                )}
                {hasMobileActions && (
                  <div className="hidden items-center gap-1 max-[600px]:inline-flex [@media(hover:none)]:inline-flex">
                    {showMobileReact && (
                      <ReactionPickerTrigger
                        compact
                        showQuickStrip={false}
                        align="left"
                        onToggle={(emoji) => void mutate(() => toggleBoardReactionAction(workspaceId, projectId, msg.id, emoji))}
                      />
                    )}
                    {showMobileReply && (
                      <button
                        type="button"
                        aria-label={t("Reply in thread")}
                        onClick={() => setActiveThreadId(msg.id)}
                        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-caption text-faint transition-colors hover:bg-elevated hover:text-text"
                      >
                        <MessageSquare size={12} aria-hidden />
                        <span>{t("Reply")}</span>
                      </button>
                    )}
                    {showMobileMore && (
                      <Menu
                        width={176}
                        align="left"
                        ariaLabel={t("More actions")}
                        triggerClassName="inline-flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text"
                        trigger={<MoreHorizontal size={14} aria-hidden />}
                      >
                        {(close) => (
                          <>
                            {canManage && (
                              <MenuItem
                                onSelect={() => {
                                  close();
                                  void mutate(() => togglePinBoardMessageAction(workspaceId, projectId, msg.id));
                                }}
                              >
                                {msg.pinnedAt ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
                                {t(msg.pinnedAt ? "Unpin" : "Pin to board")}
                              </MenuItem>
                            )}
                            {isAuthor && canComment && (
                              <MenuItem
                                onSelect={() => {
                                  close();
                                  setEditing({ id: msg.id, body: msg.body });
                                }}
                              >
                                <Pencil size={13} aria-hidden />
                                {t("Edit")}
                              </MenuItem>
                            )}
                            {(isAuthor || canManage) && (
                              <>
                                {(canManage || (isAuthor && canComment)) && <MenuSeparator />}
                                <MenuItem
                                  danger
                                  onSelect={() => {
                                    close();
                                    void mutate(() => deleteBoardMessageAction(workspaceId, projectId, msg.id));
                                  }}
                                >
                                  <Trash2 size={13} aria-hidden />
                                  {t("Delete")}
                                </MenuItem>
                              </>
                            )}
                          </>
                        )}
                      </Menu>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
          {/* Floating Slack/Discord hover action toolbar (desktop hover only; mobile uses compact action row above) */}
          {!isEditing && (canComment || canManage || isAuthor) && (
            <div className="absolute right-2 top-1.5 flex items-center gap-0.5 rounded-xl bg-overlay px-1 py-0.5 opacity-0 shadow-[var(--shadow-popover)] transition-opacity focus-within:opacity-100 group-hover:opacity-100 max-[600px]:hidden [@media(hover:none)]:hidden">
              {canComment && (
                <ReactionPickerTrigger
                  compact={inThread}
                  showQuickStrip={!inThread}
                  triggerTestId={`board-reactions-${msg.id}`}
                  onToggle={(emoji) => void mutate(() => toggleBoardReactionAction(workspaceId, projectId, msg.id, emoji))}
                />
              )}
              {!inThread && !msg.parentId && canComment && (
                <button
                  type="button"
                  title={t("Reply in thread")}
                  aria-label={t("Reply in thread")}
                  onClick={() => setActiveThreadId(msg.id)}
                  className="rounded-md p-1 text-faint transition-colors hover:bg-elevated hover:text-text"
                >
                  <MessageSquare size={13} aria-hidden />
                </button>
              )}
              {canManage && (
                <button
                  type="button"
                  title={t(msg.pinnedAt ? "Unpin" : "Pin to board")}
                  aria-label={t(msg.pinnedAt ? "Unpin" : "Pin to board")}
                  onClick={() => void mutate(() => togglePinBoardMessageAction(workspaceId, projectId, msg.id))}
                  className={`rounded-md p-1 transition-colors hover:bg-elevated hover:text-text ${
                    msg.pinnedAt ? "text-control-accent" : "text-faint"
                  }`}
                >
                  {msg.pinnedAt ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
                </button>
              )}
              {isAuthor && canComment && (
                <button
                  type="button"
                  title={t("Edit")}
                  aria-label={t("Edit")}
                  onClick={() => setEditing({ id: msg.id, body: msg.body })}
                  className="rounded-md p-1 text-faint transition-colors hover:bg-elevated hover:text-text"
                >
                  <Pencil size={13} aria-hidden />
                </button>
              )}
              {(isAuthor || canManage) && (
                <button
                  type="button"
                  title={t("Delete")}
                  aria-label={t("Delete")}
                  onClick={() => void mutate(() => deleteBoardMessageAction(workspaceId, projectId, msg.id))}
                  className="rounded-md p-1 text-faint transition-colors hover:bg-elevated hover:text-danger"
                >
                  <Trash2 size={13} aria-hidden />
                </button>
              )}
            </div>
          )}
        </div>
      </article>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-bg" data-testid="project-board">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {paused && (
          <div className="shrink-0 border-b border-border bg-surface px-4 py-2 text-small text-muted sm:px-6">
            {t("Project is paused — agents will not make changes until resumed.")}
          </div>
        )}

        {/* Collapsible Pinned Banner */}
        {view.pinned.length > 0 && (
          <div className="shrink-0 border-b border-border bg-surface/65 px-4 py-2 sm:px-6" data-testid="board-pinned-banner">
            <div className="mx-auto max-w-[744px]">
            <button
              type="button"
              aria-expanded={pinnedOpen}
              onClick={() => setPinnedOpen((v) => !v)}
              className="flex w-full items-center gap-1.5 text-left text-small font-medium text-text"
            >
              {pinnedOpen ? <ChevronDown size={14} className="text-muted" aria-hidden /> : <ChevronRight size={14} className="text-muted" aria-hidden />}
              <Pin size={13} className="text-muted" aria-hidden />
              <span>{t("Pinned")}</span>
              <span className="ml-1 text-caption font-normal text-faint">
                {t("Followed by all agents working in this project")}
              </span>
            </button>
            {pinnedOpen && (
              <div className="mt-2 space-y-2">
                {view.pinned.map((pin) => (
                  <div
                    key={pin.id}
                    className="rounded-xl border border-border-soft bg-bg px-3 py-2 text-small"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 text-pretty text-small">
                        <span className="font-medium text-text">{pin.author.name}</span>
                        <span className="ml-2 text-text">{stripMarkdownSummary(pin.body)}</span>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => void mutate(() => togglePinBoardMessageAction(workspaceId, projectId, pin.id))}
                          className="shrink-0 rounded p-1 text-faint hover:bg-elevated hover:text-text"
                          title={t("Unpin")}
                          aria-label={t("Unpin")}
                        >
                          <PinOff size={12} aria-hidden />
                        </button>
                      )}
                    </div>
                    <ReactionBar
                      reactions={pin.reactions}
                      showAddButton={false}
                      disabled={!canComment}
                      onToggle={(emoji) => void mutate(() => toggleBoardReactionAction(workspaceId, projectId, pin.id, emoji))}
                    />
                  </div>
                ))}
              </div>
            )}
            </div>
          </div>
        )}

        {/* Main Flat Message Stream */}
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-4 max-[600px]:pb-8 sm:px-6">
          <div className="mx-auto max-w-[744px] space-y-1">
            {view.messages.length === 0 ? (
              <div className="py-16 text-center">
                <MessageSquare size={26} className="mx-auto text-faint" aria-hidden />
                <h2 className="mt-3 text-lead font-semibold text-text">
                  {t("{name} message board", { name: projectName })}
                </h2>
                <p className="mx-auto mt-1 max-w-[44ch] text-small text-faint">
                  {t("Share updates, discuss findings, @mention teammates or agents, or pin key rules for the project.")}
                </p>
              </div>
            ) : (
              view.messages.map((msg, index) => {
                const prev = index > 0 ? view.messages[index - 1] : null;
                const showDate = !prev || dayKey(prev.createdAt) !== dayKey(msg.createdAt);
                return (
                  <div key={msg.id}>
                    {showDate && (
                      <div className={`${index === 0 ? "mt-1" : "mt-6"} mb-1.5 px-3`}>
                        <span className="text-caption font-medium tabular-nums text-faint">
                          {formatDayLabel(dayKey(msg.createdAt), locale)}
                        </span>
                      </div>
                    )}
                    {renderMessage(msg, false)}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Bottom Composer */}
        {canComment && (
        <div className="shrink-0 border-t border-border bg-bg px-4 py-3 sm:px-6">
          <div className="relative mx-auto max-w-[744px]">
            {mentionQuery && mentionSuggestions.length > 0 && (
              <div className="absolute inset-x-0 bottom-full z-40 mb-2 overflow-hidden rounded-xl bg-overlay p-1 shadow-[var(--shadow-popover)]">
                {mentionSuggestions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applySuggestion(item.insert);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-small hover:bg-elevated"
                  >
                    <span className={mentionQuery.kind === "#" ? "font-mono font-medium tabular-nums whitespace-nowrap text-text" : "font-medium text-text"}>{item.label}</span>
                    <span className="truncate text-caption text-faint">{item.sub}</span>
                  </button>
                ))}
              </div>
            )}

            {error && (
              <p role="alert" className="mb-1.5 text-small text-danger">
                {t(error)}
              </p>
            )}

            {attachments.length > 0 && (
              <div className="mb-1.5 flex flex-wrap gap-1.5">
                {attachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-0.5 text-caption text-muted"
                  >
                    <FileText size={12} aria-hidden />
                    <span className="max-w-[160px] truncate">{att.name}</span>
                    <button
                      type="button"
                      aria-label={t("Remove")}
                      onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                      className="rounded-full p-0.5 hover:bg-elevated hover:text-text"
                    >
                      <X size={11} aria-hidden />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-xl border border-border bg-bg p-2 transition-[border-color,box-shadow] focus-within:border-border-strong focus-within:shadow-[0_0_0_3px_var(--color-active)]">
              <input
                ref={fileInput}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  void handleAttachFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInput.current?.click()}
                title={t("Attach file")}
                aria-label={t("Attach file")}
                className="grid size-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text"
              >
                <Paperclip size={15} aria-hidden />
              </button>
              <textarea
                ref={composerRef}
                value={body}
                rows={1}
                placeholder={isCompact ? compactPlaceholder : fullPlaceholder}
                onChange={(e) => {
                  setBody(e.target.value);
                  detectTrigger(e.target.value, e.target.selectionStart ?? e.target.value.length);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Escape" && mentionQuery) {
                    e.preventDefault();
                    setMentionQuery(null);
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendMain();
                  }
                }}
                className="max-h-[160px] min-h-[32px] min-w-0 flex-1 resize-none overflow-hidden bg-transparent py-1 text-body text-text placeholder:truncate placeholder:text-faint focus:outline-none"
              />
              <button
                type="button"
                disabled={busy || uploading || (!body.trim() && attachments.length === 0)}
                onClick={() => void sendMain()}
                data-testid="board-send"
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-accent px-3 text-small font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40"
              >
                <Send size={13} aria-hidden />
                {t("Send")}
              </button>
            </div>
          </div>
        </div>
        )}
      </div>

      {/* On-Demand Right Thread Slide-Over */}
      {activeThreadRoot && (
        <SidePanel name="project-board-thread" compact={isCompact} defaultWidth={380}>
          <aside className="flex h-full min-h-0 flex-col border-l border-border bg-bg" data-testid="board-thread-panel">
            <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
              <div className="flex items-center gap-1.5">
                <h2 className="text-body font-semibold text-text">{t("Thread")}</h2>
                <span className="text-caption tabular-nums text-faint">
                  {t("{count} replies", { count: String(activeThreadReplies.length) })}
                </span>
              </div>
              <button
                type="button"
                aria-label={t("Close")}
                onClick={() => setActiveThreadId(null)}
                className="grid size-7 place-items-center rounded-md text-muted hover:bg-elevated hover:text-text"
              >
                <X size={15} aria-hidden />
              </button>
            </header>

            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-3">
              <div className="border-b border-border-soft pb-2">{renderMessage(activeThreadRoot, true)}</div>
              {activeThreadReplies.map((reply) => renderMessage(reply, true))}
            </div>

            {canComment && (
            <div className="shrink-0 border-t border-border p-3">
              <div className="rounded-xl border border-border bg-bg p-2 focus-within:border-border-strong focus-within:shadow-[0_0_0_3px_var(--color-active)]">
                <textarea
                  value={replyBody}
                  rows={2}
                  placeholder={t("Reply in thread…")}
                  onChange={(e) => setReplyBody(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendReply();
                    }
                  }}
                  className="w-full resize-none bg-transparent text-body text-text placeholder:text-faint focus:outline-none"
                />
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-muted">
                    <input
                      type="checkbox"
                      checked={alsoToMain}
                      onChange={(e) => setAlsoToMain(e.target.checked)}
                      className="size-3.5 rounded accent-control-accent"
                    />
                    {t("Also send to board")}
                  </label>
                  <button
                    type="button"
                    disabled={busy || !replyBody.trim()}
                    onClick={() => void sendReply()}
                    data-testid="board-thread-send"
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-caption font-medium text-white hover:bg-accent-hover disabled:opacity-40"
                  >
                    {t("Reply")}
                  </button>
                </div>
              </div>
            </div>
            )}
          </aside>
        </SidePanel>
      )}
    </div>
  );
}
