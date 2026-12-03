"use client";

import { READING_PAGE_STYLE } from "@/lib/page-chrome";

import { useCallback, useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { useSearchParams } from "next/navigation";
import { DetailBreadcrumb, DetailNavigation } from "@/components/detail-navigation";
import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { useLiveTick } from "@/components/live-refresh";
import { ISSUE_DELETED, useUI, type DeletedIssue } from "@/components/ui-context";
import { getIssueDetailAction, createLabelAction, addCommentAction, addDependencyAction, createIssueAction, removeDependencyAction, reportBlockerAction, deleteIssueAction, restoreIssueAction, changeIssueCollectionAction, updateIssueDetailAction } from "@/app/actions";
import type { Label, Member } from "@/lib/issues";
import { FavoriteStar } from "@/components/ui/favorite-star";
import { EditableTitle } from "@/components/ui/editable-title";
import { readJson, RequestError } from "@/lib/ui/request";
import { useDraft } from "@/lib/ui/draft-store";
import { PanelHeader } from "./header";
import { PropertiesRow } from "./properties";
import { TaskLabelMenu } from "./label-menu";
import { DueRow } from "./due-row";
import { RecurrenceRow } from "./recurrence-row";
import { Subtasks } from "./subtasks";
import { Dependencies } from "./dependencies";
import { BlockerReport } from "./blocker-report";
import { ClaimActions } from "./claim-row";
import { ENTITY_RENAMED } from "@/lib/ui/entity-actions";
import { issueRef } from "@/lib/format";
import { SourceChatRow } from "./source-chat-row";
import { DelegationRow } from "./delegation-row";
import { DescriptionSection } from "./description";
import { ChangelogButton } from "./changelog";
import { CommentsSection } from "./comments";
import { ReviewRow } from "./review-row";
import { WatchControl } from "@/components/watch-control";
import type { FlatDetail, IssuePatch } from "./types";
import { useT } from "@/components/i18n-context";

export function IssuePanelHost({
  workspaceId,
  currentUserId,
}: {
  workspaceId: string;
  currentUserId: string;
}) {
  const { openIssueId, closeIssue, panelExpanded, setPanelExpanded } = useUI();
  if (!openIssueId) return null;
  // The detail shares the workspace with the list on wide screens.
  return (
    <aside
      className="@container/task-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-bg"
    >
      <IssuePanel
        key={openIssueId}
        workspaceId={workspaceId}
        currentUserId={currentUserId}
        id={openIssueId}
        onClose={closeIssue}
        expanded={panelExpanded}
        onToggleExpanded={() => setPanelExpanded(!panelExpanded)}
      />
    </aside>
  );
}

function IssuePanel({
  workspaceId,
  currentUserId,
  id,
  onClose,
  expanded,
  onToggleExpanded,
}: {
  workspaceId: string;
  currentUserId: string;
  id: string;
  onClose: () => void;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const t = useT();
  const [detail, setDetail] = useState<FlatDetail | null>(null);
  const [attempt, setAttempt] = useState(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const request = useRef(0);
  const [allLabels, setAllLabels] = useState<Label[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [comment, setComment] = useDraft("task-comment", id, "");
  const [commentOpen, setCommentOpen] = useState(false);
  const [canEditRelations, setCanEditRelations] = useState(false);
  const [relationError, setRelationError] = useState<string | null>(null);
  const [addingRelation, setAddingRelation] = useState<"subtask" | "dependency" | null>(null);
  const commentTrigger = useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const requestedComment=useSearchParams().get("comment");
  useScrollMemory(scrollRef,`task.${id}`,undefined,!!detail&&!requestedComment);
  const locatedComment=useRef<string|null>(null);
  useEffect(()=>{if(!detail||!requestedComment||locatedComment.current===requestedComment)return;const target=scrollRef.current?.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(requestedComment)}"]`);if(target){locatedComment.current=requestedComment;target.scrollIntoView({block:"center"});target.focus();}},[requestedComment,detail]);
  // A handed-off task just ended, and its result is a new comment.
  const [finished, setFinished] = useState(0);
  const onAgentFinished = useCallback(() => setFinished((count) => count + 1), []);
  const { toast, confirm, taskFavorites, setTaskFavorite } = useUI();
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const isFavorite = taskFavorites.some(task => task.id === id);
  // H-COLLAB-13: reload the task when another member changes something.
  const live = useLiveTick();

  async function toggleFavorite() {
    if (favoriteBusy) return;
    setFavoriteBusy(true);
    try { await setTaskFavorite(id, !isFavorite); }
    catch { toast(t("Could not save. Retry.")); }
    finally { setFavoriteBusy(false); }
  }

  function openComment(trigger: HTMLElement) {
    commentTrigger.current = trigger;
    setCommentOpen(true);
  }

  function closeComment() {
    setCommentOpen(false);
    requestAnimationFrame(() => commentTrigger.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    const controller = new AbortController();
    const seq = request.current;
    void readJson(`/api/internal/${workspaceId}/issues/${encodeURIComponent(id)}`, (data): data is FlatDetail & { canEditRelations?: boolean } => !!data && typeof data === "object" && typeof (data as FlatDetail).id === "string" && Array.isArray((data as FlatDetail).comments) && Array.isArray((data as FlatDetail).labels), controller.signal)
      .then((data) => { if (!controller.signal.aborted && seq === request.current) {setDetail(data);setCanEditRelations(data.canEditRelations === true);setError(null);} })
      .catch((err) => { if (!controller.signal.aborted) {if (err instanceof RequestError && err.status === 404) {toast(t("Task deleted — it is in Trash"));onClose();} else {if (err instanceof RequestError && err.status === 403) setDetail(null);setError(err.message);}} });
    for (const kind of ["labels", "members"] as const) {
      void readJson(`/api/internal/${workspaceId}/${kind}`, (data): data is Label[] & Member[] => Array.isArray(data), controller.signal)
        .then((data) => {if(!controller.signal.aborted) {if(kind === "labels")setAllLabels(data);else setMembers(data);} })
        .catch((err) => {if(!controller.signal.aborted)setError(err.message);});
    }
    return () => controller.abort();
  }, [id, workspaceId, live, finished, attempt]);

  async function mutate(work: () => ReturnType<typeof updateIssueDetailAction>, reportError: (message: string | null) => void = setError) {
    const seq = ++request.current; setBusy(true); reportError(null);
    const pending = queue.current.then(work); queue.current = pending.catch(() => {});
    try {
      const result = await pending;
      if (!result.ok) {reportError(result.error);return false;}
      if (seq === request.current) setDetail({...result.data.issue,comments:result.data.comments,events:result.data.events,children:result.data.children,dependencies:result.data.dependencies,blocked:result.data.blocked});
      return true;
    } catch {reportError("Could not save. Retry.");return false;}
    finally {if(seq === request.current)setBusy(false);}
  }
  async function update(patch: IssuePatch) {
    const ok = await mutate(() => updateIssueDetailAction(workspaceId, id, patch));
    if (ok && patch.title !== undefined) {
      window.dispatchEvent(new CustomEvent(ENTITY_RENAMED, { detail: { kind: "task", id, title: patch.title } }));
    }
    return ok;
  }
  function changeCollection(change: {kind:"assignee"|"label";value:string;selected:boolean}) {
    setDetail((current) => {
      if(!current)return current;
      if(change.kind === "assignee") {
        const person=members.find((member)=>member.id===change.value);
        return {...current,assignees:change.selected && person ? [...current.assignees.filter((p)=>p.id!==change.value),person] : current.assignees.filter((p)=>p.id!==change.value)};
      }
      const label=allLabels.find((label)=>label.name===change.value);
      return {...current,labels:change.selected && label ? [...current.labels.filter((l)=>l.name!==change.value),label] : current.labels.filter((l)=>l.name!==change.value)};
    });
    void mutate(() => changeIssueCollectionAction(workspaceId,id,change));
  }

  async function addSubtask(title: string) {
    if (!detail) return false;
    return mutate(async () => {
      const result = await createIssueAction(workspaceId, { title, project: detail!.projectKey, parent: detail.id });
      if (!result.ok) return result;
      return getIssueDetailAction(workspaceId, id);
    }, setRelationError);
  }
  async function addTaskDependency(identifier: string) {
    return mutate(() => addDependencyAction(workspaceId, id, identifier), setRelationError);
  }
  async function removeTaskDependency(identifier: string) {
    return mutate(() => removeDependencyAction(workspaceId, id, identifier));
  }

  async function submitBlocker(body: string) { return mutate(() => reportBlockerAction(workspaceId,id,body)); }

  async function submitComment(parentId?: string): Promise<{ ok: boolean; error?: string }> {
    if (!detail || !comment.trim() || busy) return { ok: false };
    setBusy(true);
    try {
      const result = await addCommentAction(workspaceId, detail.id, comment, { parentId: parentId ?? null });
      if (!result.ok) return { ok: false, error: result.error };
      setComment("");
      setDetail({ ...result.data.issue, comments: result.data.comments, events: result.data.events, children: result.data.children, dependencies: result.data.dependencies, blocked: result.data.blocked });
      return { ok: true };
    } catch {
      return { ok: false, error: "Could not save. Retry." };
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!detail || !(await confirm(t("Move “{title}” to Trash?", {title:detail.title}), { body: t("You can restore it from the Trash."), action: t("Move to Trash") }))) return;
    const result = await deleteIssueAction(workspaceId, detail.id);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    // Documents that reference this task turn the chip back into text right away,
    // rather than waiting for the refreshed page to replace the task list.
    window.dispatchEvent(
      new CustomEvent<DeletedIssue>(ISSUE_DELETED, {
        detail: { id: result.data, identifier: detail.identifier, title: detail.title },
      })
    );
    toast(t("Task deleted — it is in Trash"), {label:t("Undo"),run:async()=>{const result=await restoreIssueAction(workspaceId,id);if(!result.ok)toast(t(result.error));}});
    onClose();
  }

  if (!detail) return <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-body text-muted"><p role={error ? "alert" : "status"}>{error ? t(error) : t("Loading…")}</p>{error && <button onClick={()=>{setError(null);setAttempt((n)=>n+1);}}>{t("Retry")}</button>}<button onClick={onClose}>{t("Close")}</button></div>;

  const comments = [...detail.comments].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  );
  // "commented" events duplicate the comment bodies above, so the changelog only
  // carries the field changes and state transitions.
  const changelog = detail.events
    .filter((event) => event.type !== "commented")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // A task an agent published is not in the pool until a reviewer approves it, so nobody
  // can move it along, reassign it or hand it to an agent before then.
  const approved = detail.reviewStatus === "approved";
  const canChangeStatus = approved && detail.assignees.some(
    (assignee) => assignee.id === currentUserId
  );
  // U-11: the newest marked review comment is the review state shown in the panel; the
  // publish gate (pending/approved) is the fallback when nobody has reviewed yet.
  const latestReview = [...comments].reverse().find((item) => item.reviewState && !item.deletedAt);
  const reviewStatus =
    latestReview?.reviewState === "approve"
      ? ("approved" as const)
      : latestReview?.reviewState === "changes_requested"
        ? ("changes_requested" as const)
        : detail.reviewStatus;
  // Keep the panel calm for ordinary approved tasks: the review bar appears only when
  // something is waiting on a decision or a review thread already exists.
  const showReview =
    detail.reviewStatus !== "approved" ||
    Boolean(latestReview) ||
    detail.delegationStatus === "review" ||
    detail.delegationStatus === "changes_requested";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col [--task-panel-gutter:var(--page-gutter,24px)]">
      <PanelHeader
        detail={detail}
        canChangeStatus={canChangeStatus}
        onUpdate={update}
        onRemove={() => void remove()}
        onClose={onClose}
        expanded={expanded}
        onToggleExpanded={onToggleExpanded}
        navigation={<DetailNavigation kind="task" id={id} workspaceId={workspaceId} panel/>}
        breadcrumb={<DetailBreadcrumb kind="task" identifier={issueRef(detail)} title={detail.title} fallback={[detail.projectName]} />}
        blocker={detail.blocked ? (
          <button type="button" data-testid="task-blocked-link" className="rounded px-1 text-small font-medium text-danger hover:underline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => {
            const target = scrollRef.current?.querySelector<HTMLElement>('[data-testid="task-dependencies"]');
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: "nearest" });
          }}>{t("Blocked")}</button>
        ) : undefined}
        watch={<>
          <WatchControl key={detail.id} workspaceId={workspaceId} scopeType="issue" scopeId={detail.id} />
          <ChangelogButton events={changelog} issueId={id} viewerId={currentUserId} />
        </>}
      />

      {/* The footer sits at the bottom of a short task, or follows the content in a long task. */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div data-reading-sheet="task" className="flex min-h-full flex-col space-y-4 pt-2 @min-[480px]/task-panel:pt-3" style={
          approved ? { ...READING_PAGE_STYLE, paddingBlockEnd: 80 } : READING_PAGE_STYLE
        }>
        {error && <div role="alert" className="text-small text-danger">{t(error)} <button onClick={()=>setAttempt((n)=>n+1)}>{t("Retry")}</button></div>}
        <EditableTitle id={`task.${id}`} value={detail.title} onSave={(title)=>update({title})}
          after={<FavoriteStar kind="task" favorite={isFavorite} disabled={favoriteBusy} onToggle={() => void toggleFavorite()} />} />
        <div
          data-testid="task-toolbar"
          className="flex min-w-0 flex-wrap items-center gap-1 pb-1"
        >
          <SourceChatRow workspaceId={workspaceId} threadId={detail.sourceThreadId} />

          <PropertiesRow
            detail={detail}
            members={members}
            onCollection={changeCollection}
            onUpdate={update}
          />
          <DueRow detail={detail} onUpdate={update} />
          <RecurrenceRow detail={detail} onUpdate={update} />
          <ClaimActions
            workspaceId={workspaceId}
            detail={detail}
            members={members}
            currentUserId={currentUserId}
            onDetail={(next) => setDetail({ ...next.issue, comments: next.comments, events: next.events, children: next.children, dependencies: next.dependencies, blocked: next.blocked })}
            onError={setError}
          >
          {(claimItems) => <TaskLabelMenu
            claimItems={claimItems}
            availableLabels={allLabels}
            selected={detail.labels}
            onToggle={(name, selected) => mutate(() => changeIssueCollectionAction(workspaceId, detail.id, { kind: "label", value: name, selected }))}
            onCreate={(name) => mutate(async () => {
              const created = await createLabelAction(workspaceId, { name });
              if (!created.ok) return created;
              setAllLabels((current) => current.some((label) => label.id === created.data.id) ? current : [...current, created.data]);
              return changeIssueCollectionAction(workspaceId, detail.id, { kind: "label", value: created.data.name, selected: true });
            })}
          />}
          </ClaimActions>
        </div>

        <DescriptionSection
          workspaceId={workspaceId}
          issueId={id}
          projectId={detail.projectId}
          onCommentSelection={(quote, trigger) => {
            if (!comment.trim()) setComment(quote.split("\n").map((line) => `> ${line}`).join("\n") + "\n\n");
            openComment(trigger);
          }}
          description={detail.description}
          onUpdate={update}
        />

        <div className={showReview || comments.length ? "shrink-0 space-y-2 border-t border-border pt-4" : undefined}>
          {showReview && (
            <ReviewRow
              workspaceId={workspaceId}
              issueId={detail.id}
              status={reviewStatus}
              members={members}
              onSaved={(next) => setDetail({ ...next.issue, comments: next.comments, events: next.events, children: next.children, dependencies: next.dependencies, blocked: next.blocked })}
              onError={setError}
            />
          )}
          <CommentsSection
            workspaceId={workspaceId}
            issueId={detail.id}
            currentUserId={currentUserId}
            canModerate={detail.createdBy === currentUserId}
            members={members}
            comments={comments}
            comment={comment}
            busy={busy}
            onCommentChange={setComment}
            composeOpen={commentOpen}
            onOpenComposer={openComment}
            onCloseComposer={closeComment}
            onSubmit={submitComment}
            onDetail={(next) => setDetail({ ...next.issue, comments: next.comments, events: next.events, children: next.children, dependencies: next.dependencies, blocked: next.blocked })}
          />
        </div>

        {(detail.children.length > 0 || detail.dependencies.length > 0 || canEditRelations) && (
          <section aria-label={t("Task details")} data-testid="task-relations" className="mt-auto shrink-0 space-y-3 border-t border-border pt-2">
            {relationError && <p role="alert" className="text-small text-danger">{t(relationError)}</p>}
            {(detail.children.length > 0 || addingRelation === "subtask") && <Subtasks
              tasks={detail.children}
              busy={busy}
              canEdit={canEditRelations}
              adding={addingRelation === "subtask"}
              onAddingChange={(open) => setAddingRelation(open ? "subtask" : null)}
              onAdd={addSubtask}
            />}
            {(detail.dependencies.length > 0 || addingRelation === "dependency") && <Dependencies
              dependencies={detail.dependencies}
              blocked={detail.blocked}
              busy={busy}
              canEdit={canEditRelations}
              adding={addingRelation === "dependency"}
              onAddingChange={(open) => setAddingRelation(open ? "dependency" : null)}
              onAdd={addTaskDependency}
              onRemove={removeTaskDependency}
            />}
            {canEditRelations && !addingRelation && (!detail.children.length || !detail.dependencies.length) && (
              <Menu ariaLabel={t("Add…")} trigger={<><Plus size={13} aria-hidden />{t("Add…")}</>} triggerClassName="inline-flex items-center gap-1 rounded px-1 py-1 text-small text-faint hover:bg-elevated hover:text-text">
                {(close) => <>
                  {detail.children.length === 0 && <MenuItem onSelect={() => { close(); setAddingRelation("subtask"); }}>{t("Add a subtask")}</MenuItem>}
                  {detail.dependencies.length === 0 && <MenuItem onSelect={() => { close(); setAddingRelation("dependency"); }}>{t("Add a dependency")}</MenuItem>}
                </>}
              </Menu>
            )}
            {canEditRelations && <BlockerReport events={detail.events} busy={busy} onSubmit={submitBlocker} />}
          </section>
        )}
        </div>
      </div>
      {approved && (
        <DelegationRow
          workspaceId={workspaceId}
          detail={detail}
          currentUserId={currentUserId}
          onClaimed={() => setDetail((task) => task ? { ...task, claimedBy: currentUserId } : task)}
          onFinished={onAgentFinished}
        />
      )}
    </div>
  );
}
