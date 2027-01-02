"use client";

import { Fragment, useState, type ReactNode } from "react";
import { CheckCircle2, CornerUpLeft, Ellipsis, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { Markdown } from "@/components/markdown";
import { MentionBox } from "@/components/mention-box";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { ReactionBar, ReactionPickerTrigger } from "@/components/ui/reaction-bar";
import { activityTime } from "@/lib/format";
import {
  deleteCommentAction,
  editCommentAction,
  restoreCommentAction,
  setCommentResolvedAction,
  toggleCommentReactionAction,
} from "@/app/actions";
import type { Comment, IssueDetail, Member } from "@/lib/issues";
import { commentAuthorName } from "./format";
import { useLocale, useT } from "@/components/i18n-context";

/** Something on the task's Activity that is not a comment: an assignment, a run, a handoff. */
export type TimelineEntry = { key: string; at: string; node: ReactNode };

/**
 * U-11 task comments: one reply level, quoted parent, edit/delete, resolve/reopen and
 * the fixed reaction set. Laid out as the panel's Activity (design-final p02/01, p02/03): a
 * 28px face, "Name commented  time", the text; other entries interleave by time. The comment
 * box is the panel's TaskComposer.
 */
export function CommentsSection({
  workspaceId,
  issueId,
  currentUserId,
  canModerate,
  comments,
  members = [],
  onReply,
  timeline = [],
  afterComment,
  onDetail,
}: {
  workspaceId: string;
  issueId: string;
  currentUserId: string;
  canModerate: boolean;
  comments: Comment[];
  members?: Member[];
  onReply: (item: Comment, name: string) => void;
  timeline?: TimelineEntry[];
  /** What follows a comment, such as the run it started. */
  afterComment?: (item: Comment) => ReactNode;
  onDetail: (detail: IssueDetail) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string } | null>(null);

  const byId = new Map(comments.map((item) => [item.id, item]));
  const topLevel = comments.filter((item) => !item.parentId);
  const replies = new Map<string, Comment[]>();
  for (const item of comments) {
    if (!item.parentId) continue;
    const root = byId.get(item.parentId);
    if (!root) continue;
    const list = replies.get(root.id) ?? [];
    list.push(item);
    replies.set(root.id, list);
  }
  const open = topLevel.filter((item) => !item.resolvedAt);
  const resolved = topLevel.filter((item) => item.resolvedAt);
  const visible = showResolved ? [...open, ...resolved] : open;

  async function run(
    id: string,
    work: () => Promise<{ ok: boolean; data?: IssueDetail; error?: string }>
  ): Promise<boolean> {
    if (pending) return false;
    setPending(id);
    try {
      const result = await work();
      if (result.ok && result.data) {
        onDetail(result.data);
        setError(null);
        return true;
      }
      if (!result.ok) setError(result.error ?? t("Could not save. Retry."));
      return false;
    } catch {
      setError(t("Could not save. Retry."));
      return false;
    } finally {
      setPending(null);
    }
  }

  function authorName(item: Comment) {
    return item.author?.id === currentUserId ? t("You") : commentAuthorName(item, t);
  }

  function quote(item: Comment) {
    const text = item.body.replace(/\s+/g, " ").trim();
    return text.length > 72 ? `${text.slice(0, 72)}…` : text;
  }

  function canDelete(item: Comment) {
    return !item.deletedAt && (canModerate || (item.author?.id ?? "") === currentUserId);
  }

  function commentRow(item: Comment, isReply: boolean) {
    const parent = item.parentId ? byId.get(item.parentId) : undefined;
    const isAuthor = (item.author?.id ?? "") === currentUserId;
    return (
      <div
        key={item.id}
        data-comment-id={item.id}
        data-testid={`comment-${item.id}`}
        data-comment-state={item.deletedAt ? "deleted" : item.resolvedAt ? "resolved" : "open"}
        tabIndex={-1}
        className={`group grid gap-x-3 ${isReply ? "mt-2.5 grid-cols-[20px_1fr] pl-10 max-[600px]:pl-7" : "grid-cols-[28px_1fr]"}`}
      >
        {item.author ? (
          <AssigneeAvatar displayName={item.author.displayName} avatar={item.author.avatar} size={isReply ? 20 : 28} />
        ) : (
          <AgentFace size={isReply ? 20 : 28} />
        )}
        <div className="min-w-0">
        <div className={`relative flex items-start justify-between gap-2 text-small ${isReply ? "min-h-5" : "min-h-7"}`}>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 py-0.5">
            <span className="min-w-0"><b className="font-medium">{authorName(item)}</b>{" "}{isReply ? t("replied") : t("commented")}</span>
            <span suppressHydrationWarning className="shrink-0 text-meta tabular-nums text-faint" title={item.createdAt}>
              {activityTime(item.createdAt, locale)}
            </span>
            {item.editedAt && !item.deletedAt && (
              <span className="text-caption text-faint" title={item.editedAt}>
                {t("edited")}
              </span>
            )}
            {item.reviewState && (
              <span
                data-testid="comment-review-badge"
                className={`inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap border text-caption font-medium ${
                  item.reviewState === "approve"
                    ? "border-transparent bg-[#e8f5ee] text-[#17694a]"
                    : "border-[#f2994a]/50 text-[#f2994a]"
                }`}
              >
                {t(item.reviewState === "approve" ? "Approved" : "Changes requested")}
              </span>
            )}
            {!isReply && item.resolvedAt && (
              <span className="inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap border border-border text-caption font-medium text-faint">
                {t("Resolved")}
              </span>
            )}
          </div>
          <span className="pointer-events-none absolute top-0 right-0 flex shrink-0 items-center gap-0.5 rounded-lg bg-bg/95 pl-1.5 opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100 max-[600px]:hidden">
            {!item.deletedAt && (
              <ReactionPickerTrigger
                triggerTestId={`comment-reactions-${item.id}`}
                itemTestIdPrefix="comment-reaction"
                disabled={pending === item.id}
                onToggle={(emoji) =>
                  void run(item.id, () =>
                    toggleCommentReactionAction(workspaceId, issueId, item.id, emoji)
                  )
                }
              />
            )}
            {!item.deletedAt && !isReply && (
              <button
                type="button"
                onClick={() => onReply(item, authorName(item))}
                data-testid={`comment-reply-${item.id}`}
                title={t("Reply")}
                aria-label={t("Reply")}
                className="rounded p-1 text-faint hover:bg-elevated hover:text-text"
              >
                <CornerUpLeft size={13} />
              </button>
            )}
            {!item.deletedAt && !isReply && (
              <button
                type="button"
                onClick={() =>
                  void run(item.id, () =>
                    setCommentResolvedAction(workspaceId, issueId, item.id, !item.resolvedAt)
                  )
                }
                data-testid={`comment-resolve-${item.id}`}
                title={item.resolvedAt ? t("Reopen") : t("Resolve")}
                aria-label={item.resolvedAt ? t("Reopen") : t("Resolve")}
                className={`rounded p-1 hover:bg-elevated ${
                  item.resolvedAt ? "text-accent" : "text-faint hover:text-accent"
                }`}
              >
                {item.resolvedAt ? <RotateCcw size={13} /> : <CheckCircle2 size={13} />}
              </button>
            )}
            {!item.deletedAt && isAuthor && (
              <button
                type="button"
                onClick={() => setEditing({ id: item.id, body: item.body })}
                data-testid={`comment-edit-${item.id}`}
                title={t("Edit")}
                aria-label={t("Edit")}
                className="rounded p-1 text-faint hover:bg-elevated hover:text-text"
              >
                <Pencil size={13} />
              </button>
            )}
            {canDelete(item) && (
              <button
                type="button"
                onClick={() => {
                  void run(item.id, () =>
                    deleteCommentAction(workspaceId, issueId, item.id)
                  ).then((ok) => {
                    if (ok) setUndo({ id: item.id });
                    setEditing(null);
                  });
                }}
                data-testid={`comment-delete-${item.id}`}
                title={t("Delete comment")}
                aria-label={t("Delete comment")}
                className="rounded p-1 text-faint hover:bg-elevated hover:text-danger"
              >
                <Trash2 size={13} />
              </button>
            )}
            {item.deletedAt && (canModerate || isAuthor) && (
              <button
                type="button"
                onClick={() =>
                  void run(item.id, () => restoreCommentAction(workspaceId, issueId, item.id))
                }
                data-testid={`comment-restore-${item.id}`}
                className="rounded px-1 py-0.5 text-caption text-muted hover:bg-elevated hover:text-text"
              >
                {t("Restore")}
              </button>
            )}
          </span>
          <span className="hidden shrink-0 items-center gap-0.5 max-[600px]:inline-flex">
            {!item.deletedAt && (
              <ReactionPickerTrigger
                compact
                showQuickStrip={false}
                disabled={pending === item.id}
                onToggle={(emoji) =>
                  void run(item.id, () =>
                    toggleCommentReactionAction(workspaceId, issueId, item.id, emoji)
                  )
                }
              />
            )}
            {!item.deletedAt && (!isReply || isAuthor || canDelete(item)) && (
              <Menu
                width={180}
                align="right"
                ariaLabel={t("More actions")}
                triggerClassName="grid size-7 place-items-center rounded-md text-faint hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                trigger={<Ellipsis size={14} aria-hidden />}
              >
                {(close) => (
                  <>
                    {!isReply && (
                      <MenuItem onSelect={() => { close(); onReply(item, authorName(item)); }}>
                        <CornerUpLeft size={14} aria-hidden className="text-muted" />
                        {t("Reply")}
                      </MenuItem>
                    )}
                    {!isReply && (
                      <MenuItem onSelect={() => {
                        close();
                        void run(item.id, () =>
                          setCommentResolvedAction(workspaceId, issueId, item.id, !item.resolvedAt)
                        );
                      }}>
                        {item.resolvedAt
                          ? <RotateCcw size={14} aria-hidden className="text-muted" />
                          : <CheckCircle2 size={14} aria-hidden className="text-muted" />}
                        {item.resolvedAt ? t("Reopen") : t("Resolve")}
                      </MenuItem>
                    )}
                    {isAuthor && (
                      <MenuItem onSelect={() => { close(); setEditing({ id: item.id, body: item.body }); }}>
                        <Pencil size={14} aria-hidden className="text-muted" />
                        {t("Edit")}
                      </MenuItem>
                    )}
                    {canDelete(item) && (
                      <>
                        {(!isReply || isAuthor) && <MenuSeparator />}
                        <MenuItem
                          danger
                          onSelect={() => {
                            close();
                            void run(item.id, () =>
                              deleteCommentAction(workspaceId, issueId, item.id)
                            ).then((ok) => {
                              if (ok) setUndo({ id: item.id });
                              setEditing(null);
                            });
                          }}
                        >
                          <Trash2 size={14} aria-hidden />
                          {t("Delete comment")}
                        </MenuItem>
                      </>
                    )}
                  </>
                )}
              </Menu>
            )}
            {item.deletedAt && (canModerate || isAuthor) && (
              <button
                type="button"
                onClick={() =>
                  void run(item.id, () => restoreCommentAction(workspaceId, issueId, item.id))
                }
                className="rounded px-1.5 py-1 text-caption text-muted hover:bg-elevated hover:text-text"
              >
                {t("Restore")}
              </button>
            )}
          </span>
        </div>
        {item.deletedAt ? (
          <p className="mt-0.5 text-small italic text-faint">{t("Comment deleted")}</p>
        ) : editing?.id === item.id ? (
          <div className="mt-1">
            <MentionBox
              value={editing.body}
              members={members}
              busy={Boolean(pending)}
              onChange={(body) => setEditing({ id: item.id, body })}
              onSubmit={() => {
                if (!editing.body.trim()) return;
                void run(item.id, () =>
                  editCommentAction(workspaceId, issueId, item.id, editing.body)
                ).then((ok) => {
                  if (ok) setEditing(null);
                });
              }}
            />
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="mt-1 text-small text-muted hover:text-text"
            >
              {t("Cancel")}
            </button>
          </div>
        ) : (
          <div className="text-prose text-text" data-testid="comment-body">
            {item.body ? (
              <Markdown source={item.body} prose />
            ) : item.reviewState ? (
              <span className="text-small italic text-faint">{t("No comment")}</span>
            ) : null}
          </div>
        )}
        {isReply && parent && !item.deletedAt && (
          <p className="mt-0.5 text-caption text-faint">
            {t("Replying to {name}: “{quote}”", {
              name: authorName(parent),
              quote: quote(parent),
            })}
          </p>
        )}
        {!item.deletedAt && item.reactions.length > 0 && (
          <ReactionBar
            reactions={item.reactions}
            disabled={pending === item.id}
            summaryTestId={`comment-reaction-summary-${item.id}`}
            itemTestIdPrefix="comment-reaction"
            onToggle={(emoji) =>
              void run(item.id, () =>
                toggleCommentReactionAction(workspaceId, issueId, item.id, emoji)
              )
            }
          />
        )}
        </div>
      </div>
    );
  }

  // Comments and the other entries in time order; a comment's replies and what it started stay under it.
  const entries: { at: string; key: string; node: ReactNode }[] = [
    ...visible.map((item) => ({
      at: item.createdAt,
      key: item.id,
      node: (
        <div data-testid="comment-thread">
          {commentRow(item, false)}
          {(replies.get(item.id) ?? []).map((reply) => commentRow(reply, true))}
          {afterComment?.(item)}
        </div>
      ),
    })),
    ...timeline,
  ].sort((a, b) => a.at.localeCompare(b.at));

  return (
    <div data-testid="task-comments" className="flex flex-col gap-5">
      {entries.map((entry) => <Fragment key={entry.key}>{entry.node}</Fragment>)}
      {resolved.length > 0 && (
        <button
          type="button"
          onClick={() => setShowResolved((current) => !current)}
          data-testid="toggle-resolved-comments"
          className="self-start pl-10 text-small tabular-nums text-faint hover:text-text"
        >
          {showResolved
            ? t("Hide {count} resolved", { count: resolved.length })
            : t("Show {count} resolved", { count: resolved.length })}
        </button>
      )}
      {error && (
        <p role="alert" className="pl-10 text-small text-danger">
          {t(error)}
        </p>
      )}
      {undo && (
        <div className="flex items-center gap-2 pl-10 text-small text-faint">
          <span>{t("Comment deleted")}</span>
          <button
            type="button"
            onClick={() => {
              void run(undo.id, () =>
                restoreCommentAction(workspaceId, issueId, undo.id)
              );
              setUndo(null);
            }}
            data-testid="comment-undo-delete"
            className="text-accent hover:underline"
          >
            {t("Undo")}
          </button>
        </div>
      )}
    </div>
  );
}
