"use client";

import { SquadLimitNotice, useSquadOfTask } from "@/components/squads-view";
import { assignSquadAction } from "@/app/squad-actions";

import { useCallback, useEffect, useRef, useState } from "react";
import { Link2, ListTree, OctagonAlert, Plus } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { useSearchParams } from "next/navigation";
import { DetailNavigation } from "@/components/detail-navigation";
import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { useLiveTick } from "@/components/live-refresh";
import { ISSUE_DELETED, useUI, type DeletedIssue } from "@/components/ui-context";
import { getIssueDetailAction, createLabelAction, addCommentAction, addDependencyAction, createIssueAction, removeDependencyAction, reportBlockerAction, deleteIssueAction, restoreIssueAction, changeIssueCollectionAction, updateIssueDetailAction } from "@/app/actions";
import type { Label, Member } from "@/lib/issues";
import type { AssigneeCandidates } from "@/lib/org/assignees";
import { EditableTitle } from "@/components/ui/editable-title";
import { readJson, RequestError } from "@/lib/ui/request";
import { useDraft } from "@/lib/ui/draft-store";
import { PanelHeader } from "./header";
import { PropertiesGrid } from "./properties";
import { TaskLabelMenu } from "./label-menu";
import { RecurrenceRow } from "./recurrence-row";
import { Subtasks } from "./subtasks";
import { Dependencies } from "./dependencies";
import { BlockerReport } from "./blocker-report";
import { ClaimActions } from "./claim-row";
import { ENTITY_RENAMED } from "@/lib/ui/entity-actions";
import { SourceChatRow } from "./source-chat-row";
import { Bot } from "lucide-react";
import { answerDelegationAction } from "@/app/agent-actions";
import { translateApprovalMessage } from "@/lib/org/candidate-i18n";
import { DelegationRow, type InlineApprovalState } from "./delegation-row";
import { DescriptionSection } from "./description";
import { ChangelogButton } from "./changelog";
import { CommentsSection } from "./comments";
import { TaskComposer } from "./composer";
import { useActivity } from "./activity";
import type { TaskRun } from "@/lib/org/task-runs";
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
      className="tacos-panel-enter @container/task-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-bg"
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
  const [assigneeCandidates, setAssigneeCandidates] = useState<AssigneeCandidates | null>(null);
  const [comment, setComment] = useDraft("task-comment", id, "");
  const [runs, setRuns] = useState<TaskRun[]>([]);
  const [replyTo, setReplyTo] = useState<{ id: string; name: string } | null>(null);
  const [composerFocus, setComposerFocus] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [blockerOpen, setBlockerOpen] = useState(false);
  const [canEditRelations, setCanEditRelations] = useState(false);
  const [relationError, setRelationError] = useState<string | null>(null);
  const [addingRelation, setAddingRelation] = useState<"subtask" | "dependency" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const requestedComment=useSearchParams().get("comment");
  useScrollMemory(scrollRef,`task.${id}`,undefined,!!detail&&!requestedComment);
  const locatedComment=useRef<string|null>(null);
  useEffect(()=>{if(!detail||!requestedComment||locatedComment.current===requestedComment)return;const target=scrollRef.current?.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(requestedComment)}"]`);if(target){locatedComment.current=requestedComment;target.scrollIntoView({block:"center"});target.focus();}},[requestedComment,detail]);
  // A handed-off task just ended, and its result is a new comment.
  const [finished, setFinished] = useState(0);
  const [approvalState, setApprovalState] = useState<InlineApprovalState | null>(null);
  const [approvalBusy, setApprovalBusy] = useState<string | null>(null);
  const [delegationRefresh, setDelegationRefresh] = useState(0);
  const onAgentFinished = useCallback(() => setFinished((count) => count + 1), []);
  const { toast, confirm, taskFavorites, setTaskFavorite } = useUI();
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const isFavorite = taskFavorites.some(task => task.id === id);
  // H-COLLAB-13: reload the task when another member changes something.
  const live = useLiveTick();
  const squad = useSquadOfTask(workspaceId, id, detail?.squadId ?? null, detail?.updatedAt);

  async function toggleFavorite() {
    if (favoriteBusy) return;
    setFavoriteBusy(true);
    try { await setTaskFavorite(id, !isFavorite); }
    catch { toast(t("Could not save. Retry.")); }
    finally { setFavoriteBusy(false); }
  }

  // The comment box is always at the foot of the panel; these put the caret in it.
  function openComment() {
    setComposerFocus((count) => count + 1);
  }
  useEffect(() => {
    const controller = new AbortController();
    const seq = request.current;
    void readJson(`/api/internal/${workspaceId}/issues/${encodeURIComponent(id)}`, (data): data is FlatDetail & { canEditRelations?: boolean; runs?: TaskRun[] } => !!data && typeof data === "object" && typeof (data as FlatDetail).id === "string" && Array.isArray((data as FlatDetail).comments) && Array.isArray((data as FlatDetail).labels), controller.signal)
      .then((data) => { if (!controller.signal.aborted && seq === request.current) {setDetail(data);setRuns(data.runs ?? []);setCanEditRelations(data.canEditRelations === true);setError(null);} })
      .catch((err) => { if (!controller.signal.aborted) {if (err instanceof RequestError && err.status === 404) {toast(t("Task deleted — it is in Trash"));onClose();} else {if (err instanceof RequestError && err.status === 403) setDetail(null);setError(err.message);}} });
    for (const kind of ["labels", "members"] as const) {
      void readJson(`/api/internal/${workspaceId}/${kind}`, (data): data is Label[] & Member[] => Array.isArray(data), controller.signal)
        .then((data) => {if(!controller.signal.aborted) {if(kind === "labels")setAllLabels(data);else setMembers(data);} })
        .catch((err) => {if(!controller.signal.aborted)setError(err.message);});
    }
    void readJson<AssigneeCandidates>(
      `/api/internal/${workspaceId}/members?for=assign`,
      (data): data is AssigneeCandidates => !!data && typeof data === "object" && Array.isArray((data as AssigneeCandidates).people),
      controller.signal
    )
      .then((data) => { if (!controller.signal.aborted) setAssigneeCandidates(data); })
      .catch(() => {});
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
    const isAgentCandidate = Boolean(
      change.kind === "assignee" &&
      assigneeCandidates &&
      (assigneeCandidates.sharedAgents.some((a) => a.id === change.value) || assigneeCandidates.mine?.id === change.value)
    );
    setDetail((current) => {
      if(!current)return current;
      if(change.kind === "assignee") {
        const person = members.find((member)=>member.id===change.value);
        const agentCandidate = !person && assigneeCandidates
          ? [...assigneeCandidates.sharedAgents, ...(assigneeCandidates.mine ? [assigneeCandidates.mine] : [])].find((c) => c.id === change.value)
          : undefined;
        const added: FlatDetail["assignees"][number] | undefined = person ?? (agentCandidate
          ? { id: agentCandidate.id, username: agentCandidate.name, displayName: agentCandidate.name, avatar: agentCandidate.avatar, kind: "agent" }
          : undefined);
        return {...current,assignees:change.selected && added ? [...current.assignees.filter((p)=>p.id!==change.value),added] : current.assignees.filter((p)=>p.id!==change.value)};
      }
      const label=allLabels.find((label)=>label.name===change.value);
      return {...current,labels:change.selected && label ? [...current.labels.filter((l)=>l.name!==change.value),label] : current.labels.filter((l)=>l.name!==change.value)};
    });
    void mutate(() => changeIssueCollectionAction(workspaceId,id,change)).then((ok) => {
      if (ok && isAgentCandidate) {
        setDelegationRefresh((n) => n + 1);
        setFinished((n) => n + 1);
      }
    });
  }

  function assignSquad(squadId: string | null) {
    void mutate(() => assignSquadAction(workspaceId, id, squadId)).then((ok) => {
      if (ok) {
        setDelegationRefresh((n) => n + 1);
        setFinished((n) => n + 1);
      }
    });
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

  async function submitComment() {
    if (!detail || !comment.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await addCommentAction(workspaceId, detail.id, comment, { parentId: replyTo?.id ?? null });
      if (!result.ok) { setError(result.error); return; }
      setComment("");
      setReplyTo(null);
      setDetail({ ...result.data.issue, comments: result.data.comments, events: result.data.events, children: result.data.children, dependencies: result.data.dependencies, blocked: result.data.blocked });
      // A comment that @-mentions a shared agent starts a run: load it for the card under the comment.
      setFinished((count) => count + 1);
    } catch {
      setError("Could not save. Retry.");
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
    toast(t("Task deleted — it is in Trash"), {label:t("Undo"),run:async()=>{const result=await restoreIssueAction(workspaceId,id);if(!result.ok)toast(t(result.error));}}, { tag: `issue-deleted:${detail.id}` });
    onClose();
  }

  // Activity besides comments, and the run card under a comment (hooks run before the early return).
  const activity = useActivity({
    events: detail?.events ?? [],
    runs,
    comments: detail?.comments ?? [],
    squad,
    workspaceId,
    currentUserId,
    assigneeNames: (detail?.assignees ?? []).map((person) => person.id === currentUserId ? t("You") : person.displayName),
  });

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
  // U-11: the newest marked review comment is the review state shown in the panel; when an agent
  // delegation run is waiting for review on an otherwise approved task, show it as pending review
  // rather than misleadingly displaying "Approved".
  const latestReview = [...comments].reverse().find((item) => item.reviewState && !item.deletedAt);
  const delegationReview = detail.delegationStatus === "review" && detail.reviewStatus === "approved";
  const reviewStatus = delegationReview
    ? ("pending" as const)
    : detail.delegationStatus === "changes_requested" && !latestReview
      ? ("changes_requested" as const)
      : latestReview?.reviewState === "approve"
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
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PanelHeader
        detail={detail}
        onRemove={() => void remove()}
        onClose={onClose}
        expanded={expanded}
        onToggleExpanded={onToggleExpanded}
        favorite={isFavorite}
        onToggleFavorite={() => void toggleFavorite()}
        onOpenHistory={() => setHistoryOpen(true)}
        items={canEditRelations ? [
          ...(detail.children.length === 0 ? [{ label: t("Add a subtask"), icon: <ListTree size={14} aria-hidden className="text-muted" />, onSelect: () => setAddingRelation("subtask") }] : []),
          ...(detail.dependencies.length === 0 ? [{ label: t("Add a dependency"), icon: <Link2 size={14} aria-hidden className="text-muted" />, onSelect: () => setAddingRelation("dependency") }] : []),
          { label: t("Report a blocker"), icon: <OctagonAlert size={14} aria-hidden className="text-muted" />, onSelect: () => setBlockerOpen(true) },
        ] : undefined}
        navigation={<DetailNavigation kind="task" id={id} workspaceId={workspaceId} panel chevrons/>}
        blocker={detail.blocked ? (
          <button type="button" data-testid="task-blocked-link" className="mr-1 rounded px-1 text-small font-medium text-danger hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring" onClick={() => {
            const target = scrollRef.current?.querySelector<HTMLElement>('[data-testid="task-dependencies"]');
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: "nearest" });
          }}>{t("Blocked")}</button>
        ) : undefined}
        agent={approved ? (
          <DelegationRow
            workspaceId={workspaceId}
            detail={detail}
            currentUserId={currentUserId}
            onClaimed={() => setDetail((task) => task ? { ...task, claimedBy: currentUserId } : task)}
            onFinished={onAgentFinished}
            onApprovalChange={setApprovalState}
            refreshSignal={delegationRefresh}
          />
        ) : undefined}
        watch={<WatchControl key={detail.id} workspaceId={workspaceId} scopeType="issue" scopeId={detail.id} iconOnly />}
      />
      <ChangelogButton events={changelog} issueId={id} viewerId={currentUserId} open={historyOpen} onOpenChange={setHistoryOpen} />

      <div ref={scrollRef} className="@container min-h-0 flex-1 overflow-y-auto">
        <div data-reading-sheet="task" className="mx-auto flex min-h-full w-full max-w-[680px] flex-col px-5 pt-2 pb-6">
        {error && <div role="alert" className="mb-2 text-small text-danger">{t(error)} <button onClick={()=>setAttempt((n)=>n+1)}>{t("Retry")}</button></div>}
        <div className="mb-4"><EditableTitle id={`task.${id}`} value={detail.title} onSave={(title)=>update({title})} /></div>
        <SourceChatRow workspaceId={workspaceId} threadId={detail.sourceThreadId} />
        <PropertiesGrid
          detail={detail}
          squad={squad}
          reviewer={squad?.reviewer ?? null}
          members={members}
          assigneeCandidates={assigneeCandidates}
          canChangeStatus={canChangeStatus}
          onCollection={changeCollection}
          onAssignSquad={assignSquad}
          onUpdate={update}
          recurrence={<RecurrenceRow detail={detail} onUpdate={update} />}
          more={<>
            {!detail.recurrence && <RecurrenceRow detail={detail} onUpdate={update} />}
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
          </>}
        />

        <div className="mt-4">
          <DescriptionSection
            workspaceId={workspaceId}
            issueId={id}
            projectId={detail.projectId}
            onCommentSelection={(quote) => {
              if (!comment.trim()) setComment(quote.split("\n").map((line) => `> ${line}`).join("\n") + "\n\n");
              openComment();
            }}
            description={detail.description}
            onUpdate={update}
          />
        </div>

        {(detail.children.length > 0 || detail.dependencies.length > 0 || addingRelation || blockerOpen || detail.events.some((event) => event.type === "blocker_reported")) && (
          <section aria-label={t("Task details")} data-testid="task-relations" className="mt-3 shrink-0 space-y-3">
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
            {canEditRelations && !addingRelation && (detail.children.length > 0 || detail.dependencies.length > 0) && (!detail.children.length || !detail.dependencies.length) && (
              <Menu ariaLabel={t("Add…")} trigger={<><Plus size={13} aria-hidden />{t("Add…")}</>} triggerClassName="-ml-1 inline-flex items-center gap-1 rounded px-1 py-1 text-small text-faint hover:bg-elevated hover:text-text">
                {(close) => <>
                  {detail.children.length === 0 && <MenuItem onSelect={() => { close(); setAddingRelation("subtask"); }}>{t("Add a subtask")}</MenuItem>}
                  {detail.dependencies.length === 0 && <MenuItem onSelect={() => { close(); setAddingRelation("dependency"); }}>{t("Add a dependency")}</MenuItem>}
                </>}
              </Menu>
            )}
            {canEditRelations && <BlockerReport events={detail.events} busy={busy} onSubmit={submitBlocker} open={blockerOpen} onOpenChange={setBlockerOpen} />}
          </section>
        )}

        {squad?.limit && (
          <div className="mt-4">
            <SquadLimitNotice
              squad={squad}
              onReassign={() => void mutate(() => assignSquadAction(workspaceId, detail.id, null))}
              onReply={() => openComment()}
            />
          </div>
        )}
        {approvalState && approvalState.cards.length > 0 && (
          <div className="mt-4 space-y-2 rounded-lg border border-border-strong bg-surface p-3" data-testid="task-inline-approval">
            <div className="flex items-center gap-2 text-small font-medium text-text">
              <Bot size={14} className="shrink-0 text-muted" aria-hidden />
              <span>{t("{agent} needs your approval", { agent: approvalState.agentName })}</span>
            </div>
            {approvalState.cards.map((card) => (
              <div key={card.requestId} className="flex flex-col gap-2 rounded-md border border-border bg-bg p-2.5 text-small">
                <span className="text-text">{translateApprovalMessage(card.message, t)}</span>
                {card.params !== undefined && (
                  <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded bg-surface p-2 text-caption text-muted">
                    {JSON.stringify(card.params, null, 2)}
                  </pre>
                )}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={approvalBusy === card.requestId}
                    onClick={async () => {
                      setApprovalBusy(card.requestId);
                      try {
                        const res = await answerDelegationAction(workspaceId, detail.id, approvalState.runId, card.requestId, true);
                        if (!res.ok) setError(res.error);
                        setDelegationRefresh((n) => n + 1);
                      } finally {
                        setApprovalBusy(null);
                      }
                    }}
                    className="inline-flex h-[30px] items-center justify-center rounded-lg bg-accent px-3 text-small font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40"
                  >
                    {t("Allow")}
                  </button>
                  <button
                    type="button"
                    disabled={approvalBusy === card.requestId}
                    onClick={async () => {
                      setApprovalBusy(card.requestId);
                      try {
                        const res = await answerDelegationAction(workspaceId, detail.id, approvalState.runId, card.requestId, false);
                        if (!res.ok) setError(res.error);
                        setDelegationRefresh((n) => n + 1);
                      } finally {
                        setApprovalBusy(null);
                      }
                    }}
                    className="inline-flex h-[30px] items-center justify-center rounded-lg border border-border bg-bg px-3 text-small text-text transition-colors hover:bg-active disabled:opacity-40"
                  >
                    {t("Deny")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {showReview && (
          <div className="mt-4">
            <ReviewRow
              workspaceId={workspaceId}
              issueId={detail.id}
              status={reviewStatus}
              members={members}
              delegation={delegationReview}
              onSaved={(next) => setDetail({ ...next.issue, comments: next.comments, events: next.events, children: next.children, dependencies: next.dependencies, blocked: next.blocked })}
              onDelegationReviewed={() => {
                setDelegationRefresh((n) => n + 1);
                onAgentFinished();
              }}
              onError={setError}
            />
          </div>
        )}

        <section aria-label={t("Activity")} className="mt-7 shrink-0 border-t border-border-soft pt-5" data-task-activity>
          <h3 className="mb-3.5 text-meta font-medium text-faint">{t("Activity")}</h3>
          <CommentsSection
            workspaceId={workspaceId}
            issueId={detail.id}
            currentUserId={currentUserId}
            canModerate={detail.createdBy === currentUserId}
            members={members}
            comments={comments}
            leaderName={squad?.leaderName ?? null}
            timeline={activity.timeline}
            afterComment={activity.afterComment}
            onReply={(item, name) => { setReplyTo({ id: item.id, name }); openComment(); }}
            onDetail={(next) => setDetail({ ...next.issue, comments: next.comments, events: next.events, children: next.children, dependencies: next.dependencies, blocked: next.blocked })}
          />
        </section>
        </div>
      </div>
      <TaskComposer
        workspaceId={workspaceId}
        members={members}
        value={comment}
        busy={busy}
        replyTo={replyTo?.name ?? null}
        onCancelReply={() => setReplyTo(null)}
        onChange={setComment}
        onSubmit={() => void submitComment()}
        focusOn={composerFocus || undefined}
      />
    </div>
  );
}
