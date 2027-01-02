"use client";

import { useDraft } from "@/lib/ui/draft-store";
import { useCallback,useEffect, useMemo,useRef, useState } from "react";
import { VirtualStack,type VirtualStackHandle } from "./ui/virtual-stack";
import { loadPageCommentBodiesAction } from "@/app/pages-actions";
import { InlineCommentCard, InlineCommentLine } from "@/components/ui/inline-comment-card";
import { SidePanel } from "@/components/ui/side-panel";
import { editPageCommentAction, removePageCommentAction, restorePageCommentAction, togglePageCommentReactionAction } from "@/app/pages-actions";
import { ReactionBar, ReactionPickerTrigger } from "@/components/ui/reaction-bar";
import { Check, MessageSquare, RotateCcw, Trash2, X } from "lucide-react";
import { Markdown } from "@/components/markdown";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { MentionBox } from "@/components/mention-box";
import { useLocale, useT } from "@/components/i18n-context";
import { timeAgo } from "@/lib/format";
import type { DocAnchor } from "@/lib/doc-anchor";
import type { Member } from "@/lib/issues";
import type { PageComment } from "@/lib/page-comments";

export function DocCommentsPanel({
  comments,
  workspaceId,
  onChanged,
  onReload,
  loadError,
  loading,
  pageId,
  members,
  userId,
  isOwner,
  canComment,
  compact,
  located,
  draftAnchor,
  active,
  busy,
  onAdd,
  onResolve,
  onRemove,
  onSelect,
  onClearDraft,
  onClose,
  page,
  onShare,
  inline = false,
  onSent,
}: {
  inline?: boolean;
  onSent?: () => void;
  workspaceId:string;
  onChanged:(comments:PageComment[],bodyOnly?:boolean)=>void;
  onReload:()=>void;
  loadError:string|null;
  loading:boolean;
  comments: PageComment[];
  pageId: string;
  members: Member[];
  userId: string | null;
  isOwner: boolean;
  canComment: boolean;
  page: { shared: boolean; createdBy: string };
  onShare?: () => void;
  compact: boolean;
  // Comments whose quote can still be found in the text.
  located: Set<string>;
  draftAnchor: DocAnchor | null;
  active: string | null;
  busy: boolean;
  onAdd: (body: string,parentId?:string) => Promise<boolean>;
  onResolve: (id: string, resolved: boolean) => void;
  onRemove: (id: string) => void;
  onSelect: (id: string) => void;
  onClearDraft: () => void;
  onClose: (reason?: "outside") => void;
}) {
  const t = useT();
  const locale = useLocale();
  const draftKey = inline
    ? `${pageId}.${draftAnchor ? JSON.stringify([draftAnchor.prefix, draftAnchor.quote, draftAnchor.suffix]) : active ?? "thread"}`
    : `${pageId}.${draftAnchor?.quote ?? "document"}`;
  const [draft,setDraft]=useDraft<{body:string;parentId:string|null}>(inline ? "inline-document-comment" : "document-comment-v2",draftKey,{body:"",parentId:null});
  const body=draft.body,replyTo=draft.parentId;
  const [inlineReply, setInlineReply] = useState(false);
  const setBody=(body:string)=>setDraft(old=>({...old,body}));
  const setReplyTo=(parentId:string|null)=>setDraft(old=>({...old,parentId}));
  const [editDraft,setEditDraft]=useDraft<{id:string|null;body:string}>("document-comment-edit-v2",pageId,{id:null,body:""});
  const editId=editDraft.id,editBody=editDraft.body;
  const setEditId=(id:string|null)=>setEditDraft(old=>({...old,id}));
  const setEditBody=(body:string)=>setEditDraft(old=>({...old,body}));
  const [actionError,setActionError]=useState<string|null>(null),[pending,setPending]=useState(false);
  const list=useRef<HTMLDivElement>(null),virtual=useRef<VirtualStackHandle>(null),loadingIds=useRef(new Set<string>());
  const loadBodies=useCallback((rows:PageComment[])=>{const ids=rows.filter(row=>!row.bodyLoaded&&!loadingIds.current.has(row.id)).map(row=>row.id).slice(0,100);if(!ids.length)return;for(const id of ids)loadingIds.current.add(id);void loadPageCommentBodiesAction(workspaceId,pageId,ids).then(result=>{if(result.ok)onChanged(result.data,true);else setActionError(result.error);}).catch(()=>setActionError("Could not load comments. Retry.")).finally(()=>{for(const id of ids)loadingIds.current.delete(id);});},[workspaceId,pageId,onChanged]);

  async function change(work:()=>Promise<{ok:boolean;data?:PageComment[];error?:string}>){if(pending)return false;setPending(true);try{const result=await work();if(!result.ok){setActionError(result.error??"Could not save. Retry.");return false;}if(result.data)onChanged(result.data);setEditId(null);setActionError(null);return true;}catch{setActionError("Could not save. Retry.");return false;}finally{setPending(false);}}
  const [showResolved, setShowResolved] = useState(false);
  const resolvedVisible=showResolved||comments.some(comment=>comment.id===active&&comment.resolvedAt);
  const open = useMemo(()=>comments.filter(comment=>!comment.resolvedAt),[comments]);
  const resolved = useMemo(()=>comments.filter(comment=>comment.resolvedAt),[comments]);
  const visible=useMemo(()=>resolvedVisible?[...open,...resolved]:open,[open,resolved,resolvedVisible]);
  useEffect(()=>{if(active){const index=visible.findIndex(row=>row.id===active);if(index>=0)virtual.current?.scrollToIndex(index);}},[active,resolvedVisible,visible]);


  async function submit() {
    if (await onAdd(body, replyTo ?? (inline && !draftAnchor ? active ?? undefined : undefined))) {setBody("");setReplyTo(null);setInlineReply(false);setWholeDocument(false);onSent?.();}
  }

  // design-final p09/02: one card per thread — the quoted passage, each message, a Reply field and
  // Resolve — then "Comment on the whole document" under the cards.
  const replies = useMemo(() => {
    const map = new Map<string, PageComment[]>();
    for (const comment of comments) if (comment.parentId) map.set(comment.parentId, [...(map.get(comment.parentId) ?? []), comment]);
    return map;
  }, [comments]);
  const threads = useMemo(() => visible.filter((comment) => !comment.parentId || !comments.some((root) => root.id === comment.parentId)), [visible, comments]);
  const [wholeDocument, setWholeDocument] = useState(false);

  function message(comment: PageComment) {
    const canRemove = isOwner || comment.author?.id === userId;
    return (
      <div key={comment.id} data-doc-comment data-comment-id={comment.id} className="group/message grid grid-cols-[20px_minmax(0,1fr)] gap-2 text-body leading-[1.55] text-text">
        {comment.author?.agent ? <AgentFace size={20} /> : comment.author ? <AssigneeAvatar displayName={comment.author.displayName} avatar={comment.author.avatar} size={20} /> : <span />}
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-meta text-faint">
            <b className="truncate font-semibold text-text">{comment.author?.displayName}</b>
            <span aria-hidden>·</span>
            <span suppressHydrationWarning className="shrink-0 tabular-nums">{commentTime(comment.createdAt, locale)}</span>
            {comment.editedAt && !comment.deletedAt && <span className="shrink-0">· {t("Edited")}</span>}
            <span className="ml-auto flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100">
              {canComment && !comment.deletedAt && (
                <ReactionPickerTrigger
                  compact
                  showQuickStrip={false}
                  disabled={pending}
                  onToggle={(emoji) => void change(() => togglePageCommentReactionAction(workspaceId, pageId, comment.id, emoji))}
                />
              )}
              {canComment && comment.author?.id === userId && !comment.deletedAt && <button type="button" disabled={pending || comment.bodyLoaded === false} onClick={(event) => { event.stopPropagation(); if (editId !== comment.id) setEditDraft({ id: comment.id, body: comment.body }); }} className="rounded px-1 hover:bg-elevated hover:text-text">{t("Edit")}</button>}
              {comment.deletedAt && canRemove && canComment && <button type="button" disabled={pending} onClick={(event) => { event.stopPropagation(); void change(() => restorePageCommentAction(workspaceId, pageId, comment.id)); }} className="rounded px-1 hover:bg-elevated hover:text-text">{t("Restore")}</button>}
              {canRemove && !comment.deletedAt && (
                <button type="button" title={t("Delete comment")} aria-label={t("Delete comment")}
                  onClick={(event) => { event.stopPropagation(); onRemove(comment.id); }}
                  className="rounded p-0.5 hover:bg-elevated hover:text-danger"><Trash2 size={12} /></button>
              )}
            </span>
          </div>
          {comment.deletedAt ? <p className="text-muted">{t("Deleted comment")}</p>
            : editId === comment.id ? <div onClick={(event) => event.stopPropagation()}>
              <textarea disabled={pending} aria-label={t("Edit comment")} value={editBody} onChange={(event) => setEditBody(event.target.value)} className="mt-1.5 w-full rounded-lg border border-border-strong bg-bg p-2 text-body" />
              <div className="mt-1.5 flex gap-3 text-small"><button type="button" disabled={pending} onClick={() => void change(() => editPageCommentAction(workspaceId, pageId, comment.id, editBody))}>{t("Save")}</button><button type="button" onClick={() => setEditId(null)}>{t("Cancel")}</button></div>
            </div>
            : comment.bodyLoaded ? <div className="text-body [&_p]:m-0 [&_p+p]:mt-2"><Markdown source={comment.body} /></div> : <span className="text-muted">{t("Loading…")}</span>}
          {!comment.deletedAt && comment.reactions?.length > 0 && (
            <ReactionBar
              reactions={comment.reactions}
              disabled={pending || !canComment}
              compact
              onToggle={(emoji) => void change(() => togglePageCommentReactionAction(workspaceId, pageId, comment.id, emoji))}
            />
          )}
        </div>
      </div>
    );
  }

  function thread(root: PageComment) {
    const on = active === root.id || (replyTo === root.id);
    return (
      <div key={root.id} data-doc-thread={root.id} onClick={() => root.quote && onSelect(root.id)}
        className={`mb-3 flex flex-col gap-2.5 rounded-xl border p-3 ${root.quote ? "cursor-pointer" : ""} ${on ? "border-border-strong shadow-[0_0_0_3px_var(--color-active)]" : "border-border"} ${root.resolvedAt ? "opacity-70" : ""}`}>
        {root.quote && <div className="line-clamp-2 border-l-2 border-[#f2c94c] pl-2 text-small text-muted">{root.quote}</div>}
        {root.quote && !root.resolvedAt && !located.has(root.id) && <p className="text-small text-faint">{t("The quoted text has changed.")}</p>}
        {message(root)}
        {(replies.get(root.id) ?? []).map(message)}
        {canComment && !root.deletedAt && !root.resolvedAt && (replyTo === root.id ? (
          <fieldset disabled={busy} onClick={(event) => event.stopPropagation()}>
            <MentionBox value={body} members={members} busy={busy} onChange={setBody} onSubmit={() => void submit()}
              focusOn={replyTo} page={page} isOwner={isOwner} onShare={onShare} placeholder={t("Reply…")} />
            <button type="button" onClick={() => setReplyTo(null)} className="mt-1 text-small text-faint hover:text-text">{t("Cancel")}</button>
          </fieldset>
        ) : (
          <button type="button" data-doc-reply={root.id} onClick={(event) => { event.stopPropagation(); setWholeDocument(false); setReplyTo(root.id); }}
            className="flex h-8 items-center rounded-lg border border-border px-2.5 text-left text-small text-faint hover:border-border-strong">{t("Reply…")}</button>
        ))}
        {canComment && !root.deletedAt && (
          <div className="flex justify-end">
            <button type="button" data-doc-resolve={root.id} onClick={(event) => { event.stopPropagation(); onResolve(root.id, !root.resolvedAt); }}
              className="inline-flex h-[30px] items-center gap-1.5 rounded-lg px-2.5 text-small text-muted hover:bg-active hover:text-text">
              {root.resolvedAt ? <RotateCcw size={13} aria-hidden /> : <Check size={13} aria-hidden />}{root.resolvedAt ? t("Reopen") : t("Resolve")}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (inline) {
    const composing = canComment && (Boolean(draftAnchor) || inlineReply || Boolean(body));
    return <div data-doc-comments="inline">
      <InlineCommentCard error={actionError ?? loadError} onClose={onClose}
        onReply={!draftAnchor && canComment && active ? () => setInlineReply(true) : undefined}
        composer={composing ? <fieldset disabled={busy}>
          <MentionBox value={body} members={members} busy={busy} onChange={setBody}
            onSubmit={() => void submit()} focusOn={composing} page={page} isOwner={isOwner} onShare={onShare}
            placeholder={draftAnchor ? undefined : t("Reply…")} />
        </fieldset> : undefined}>
        {visible.length ? <InlineThreadRows rows={visible} onLoad={loadBodies} render={(comment) => (
          <InlineCommentLine key={comment.id} author={comment.author?.displayName}
            createdAt={comment.createdAt} body={comment.body}
            reactions={comment.deletedAt ? [] : comment.reactions}
            onToggleReaction={canComment && !comment.deletedAt ? (emoji) => void change(() => togglePageCommentReactionAction(workspaceId, pageId, comment.id, emoji)) : undefined}
            onDelete={!comment.deletedAt && (isOwner || comment.author?.id === userId)
              ? () => change(() => removePageCommentAction(workspaceId, pageId, comment.id)) : undefined}
            onEdit={canComment && comment.author?.id === userId && !comment.deletedAt && comment.bodyLoaded
              ? (body) => change(() => editPageCommentAction(workspaceId, pageId, comment.id, body)) : undefined}>
            {comment.deletedAt ? t("Deleted comment") : comment.bodyLoaded ? <Markdown source={comment.body} prose /> : t("Loading…")}
          </InlineCommentLine>
        )} /> : undefined}
      </InlineCommentCard>
    </div>;
  }

  const composing = canComment && !replyTo && (Boolean(draftAnchor) || wholeDocument);
  const content = (
    <aside data-doc-comments className={`flex min-h-0 flex-col bg-bg ${compact ? "w-full" : "w-full shrink-0 border-l border-border"}`}>
      <div className="flex h-[59px] shrink-0 items-center gap-1.5 px-4 pt-[5px] text-body font-semibold text-text">
        {t("Comments")}<span className="text-small font-normal tabular-nums text-faint">{threads.filter((root) => !root.resolvedAt).length}</span>
        {loading && <span className="text-caption font-normal text-faint">{t("Loading…")}</span>}
        <button type="button" onClick={() => onClose()} aria-label={t("Close comments")} title={t("Close comments")}
          className="ml-auto grid size-7 place-items-center rounded-md text-muted hover:bg-elevated hover:text-text"><X size={15} /></button>
      </div>
      {(loadError || actionError) && <p role="alert" className="px-4 pb-2 text-small text-danger">{t(actionError ?? loadError ?? "")} <button type="button" onClick={onReload} className="underline">{t("Retry")}</button></p>}
      <VirtualStack items={threads} keyFor={(comment) => comment.id} render={thread} estimate={180} handle={virtual} scrollRef={list}
        onVisibleItems={(rows) => loadBodies(rows.flatMap((root) => [root, ...(replies.get(root.id) ?? [])]))}
        keepIndex={threads.findIndex((root) => root.id === editId || (replies.get(root.id) ?? []).some((reply) => reply.id === editId))}
        className="min-h-0 shrink overflow-y-auto px-4 pt-0.5" />
      <div className="shrink-0 px-4 pb-4 pt-1">
        {!loading && !loadError && comments.length === 0 && !composing && <p className="pb-2 text-small text-faint">{t("No comments yet.")}</p>}
        {resolved.length > 0 && <button type="button" onClick={() => setShowResolved((value) => !value)} className="block pb-2 text-left text-small tabular-nums text-faint hover:text-text">{t(showResolved ? "Hide {count} resolved" : "Show {count} resolved", { count: resolved.length })}</button>}
        {composing ? (
          <div data-doc-comment-composer className="flex flex-col gap-2 rounded-xl border border-border-strong p-3">
            {draftAnchor && (
              <div className="flex items-start gap-1">
                <div className="line-clamp-2 min-w-0 flex-1 border-l-2 border-[#f2c94c] pl-2 text-small text-muted">{draftAnchor.quote}</div>
                <button type="button" onClick={onClearDraft} aria-label={t("Comment on the whole document")} title={t("Comment on the whole document")} className="rounded p-0.5 text-faint hover:text-text"><X size={12} /></button>
              </div>
            )}
            <fieldset disabled={busy}><MentionBox value={body} members={members} busy={busy} onChange={setBody} onSubmit={() => void submit()}
              focusOn={draftAnchor ?? wholeDocument} page={page} isOwner={isOwner} onShare={onShare}
              placeholder={draftAnchor ? undefined : t("Comment on the whole document. Type @ to mention a member")} /></fieldset>
            {!draftAnchor && <button type="button" onClick={() => setWholeDocument(false)} className="self-start text-small text-faint hover:text-text">{t("Cancel")}</button>}
          </div>
        ) : canComment && (
          <button type="button" data-doc-comment-whole onClick={() => { setReplyTo(null); setWholeDocument(true); }}
            className="flex items-center gap-1.5 px-0.5 text-small text-faint hover:text-text"><MessageSquare size={13} aria-hidden />{t("Comment on the whole document")}</button>
        )}
      </div>
    </aside>
  );
  return <SidePanel name="document-discussion" compact={compact} defaultWidth={300}>{content}</SidePanel>;
}

function InlineThreadRows({ rows, onLoad, render }: {
  rows: PageComment[];
  onLoad: (rows: PageComment[]) => void;
  render: (row: PageComment) => React.ReactNode;
}) {
  useEffect(() => { onLoad(rows); }, [onLoad, rows]);
  return rows.map(render);
}

/** "09:12" today, "Yesterday", then "Nov 30" (design-final p09/02). */
function commentTime(iso: string, locale: string) {
  const at = new Date(iso), now = new Date();
  if (at.toDateString() === now.toDateString()) return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return timeAgo(iso, locale === "zh" ? "zh" : "en");
}
