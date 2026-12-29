"use client";
import { usePrimaryModifier } from "@/lib/ui/platform";
import { matchesOption } from "@/components/ui/option-search";

import { DuePicker } from "@/components/ui/due-picker";
import { readJson } from "@/lib/ui/request";
import { Modal } from "@/components/ui/modal";
import { useDraft } from "@/lib/ui/draft-store";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Calendar, ChevronRight, Ellipsis, FileText, LoaderCircle, Plus, RotateCcw, Search, Sparkles, Tag, Trash2, User, UserX, Users, X } from "lucide-react";
import { useUI } from "@/components/ui-context";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import {
  LabelPill,
  PRIORITY_META,
  PriorityIcon,
  ProjectIcon,
  STATUS_META,
  StatusIcon,
} from "@/components/icons";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { SquadFace } from "@/components/squads-view";
import { createIssueAction, listTaskFieldsAction } from "@/app/actions";
import { assignSquadAction } from "@/app/squad-actions";
import {
  createTaskTemplateAction,
  deleteTaskTemplateAction,
  listTaskTemplatesAction,
} from "@/app/task-template-actions";
import type { TaskTemplate } from "@/lib/task-templates";
import { draftIssueAction } from "@/app/ai-actions";
import { STATUS_ORDER, type Priority, type Status, type ReminderPreset } from "@/lib/constants";
import type { TaskField } from "@/lib/task-view";
import type { Label, Project } from "@/lib/issues";
import type { AssigneeCandidates, Candidate } from "@/lib/org/assignees";
import { translateCandidateName, translateCandidateNote } from "@/lib/org/candidate-i18n";
import { useT } from "@/components/i18n-context";

/** The kit's `.chip`: a 26px bordered pill in the row under the description. */
const CHIP = "inline-flex h-[26px] max-w-[220px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-[9px] text-small text-text transition-colors hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring [&_svg]:shrink-0";
const CHIP_ICON = "text-muted";
/** The kit's `.tb`: a 28px text button. */
const TEXT_BUTTON = "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text";
/** The kit's `.aid`: the note above the chips. */
const AID = "mx-5 mb-3.5 flex items-center gap-2 rounded-[10px] border border-border bg-surface px-3 py-2.5 text-small text-muted";

/** Who the task is given to: people and agents by users.id, or one squad. */
type Pick = { kind: "none" } | { kind: "users"; ids: string[] } | { kind: "squad"; id: string };
/** What a draft replaced, so Undo can put it back. */
type Before = { title: string; description: string; priority: Priority; labelNames: string[] };

function Face({ candidate, size }: { candidate: Candidate; size: number }) {
  if (candidate.kind === "squad") return <SquadFace size={size} />;
  if (candidate.kind === "agent") return <AgentFace size={size} />;
  return <AssigneeAvatar displayName={candidate.name} avatar={candidate.avatar} size={size} />;
}

/**
 * New task (design-final p06/01–04): the project and "New task" on top, a borderless title and
 * description, a row of chips (Status, Priority, Assignee, Labels, Due, More properties), and
 * the footer. The assignee menu groups people, shared agents, squads and My agent; a squad gets
 * a note on who works on it; a draft from one sentence can be redone or undone.
 */
export function NewIssueDialog({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const modifier=usePrimaryModifier();
  const [assigneeQuery,setAssigneeQuery]=useState(""),[labelQuery,setLabelQuery]=useState("");
  const { composerOpen, composerStatus, composerSeed, setComposerOpen, openIssue, aiReady, setProjectComposerOpen, confirm, toast } =
    useUI();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  // An explicit origin (for example, an Overview selection) takes precedence over the draft.
  const activeProjectId =
    searchParams.get("project") ?? pathname.match(/\/projects\/([^/]+)/)?.[1] ?? "";
  const [title, setTitle] = useDraft("create-new-issue-dialog.tsx", "title", "");
  const [description, setDescription] = useDraft("create-new-issue-dialog.tsx", "description", "");
  const [status, setStatus] = useDraft<Status>("create-new-issue-dialog.tsx", "status", "todo");
  const [priority, setPriority] = useDraft<Priority>("create-new-issue-dialog.tsx", "priority", 0);
  const [assigneeIds, setAssigneeIds] = useDraft<string[]>("create-new-issue-dialog.tsx", "assigneeIds", []);
  const [squadId, setSquadId] = useDraft<string | null>("create-new-issue-dialog.tsx", "squadId", null);
  const [labelNames, setLabelNames] = useDraft<string[]>("create-new-issue-dialog.tsx", "labelNames", []);
  const [projectId, setProjectId] = useDraft<string>("create-new-issue-dialog.tsx", "projectId", "");
  // The sentence a draft came from and what it replaced; kept with the draft so a reopened dialog still offers Redo and Undo.
  const [draftedFrom, setDraftedFrom] = useDraft<string | null>("create-new-issue-dialog.tsx", "draftedFrom", null);
  const [beforeDraft, setBeforeDraft] = useDraft<Before | null>("create-new-issue-dialog.tsx", "beforeDraft", null);
  const [dueDate,setDueDate]=useDraft<string|null>("create-task","dueDate",null);
  const [reminder,setReminder]=useDraft<ReminderPreset|null>("create-task","reminder",null);
  const [estimate,setEstimate]=useDraft<string>("create-task","estimate","");
  const [templates,setTemplates]=useState<TaskTemplate[]>([]);
  const [canManageTemplates,setCanManageTemplates]=useState(false);
  const [templateName,setTemplateName]=useState("");
  const [templateBusy,setTemplateBusy]=useState(false);
  const [fields,setFields]=useState<TaskField[]>([]);
  const [fieldValues,setFieldValues]=useDraft<Record<string,string>>("create-task","fields",{});
  const [moreOpen,setMoreOpen]=useState(false);
  const [continueCreating,setContinueCreating]=useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [labels, setLabels] = useState<Label[]>([]);
  const [candidates, setCandidates] = useState<AssigneeCandidates | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    if (!composerOpen) return;
    if(composerSeed?.dueDate)setDueDate(composerSeed.dueDate);
    if(composerSeed?.title !== undefined) setTitle(composerSeed.title);
    if(composerSeed?.description !== undefined) setDescription(composerSeed.description);
    if(composerStatus) setStatus(composerStatus);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the form resets each time the dialog opens
    setError(null);
    setBusy(false);
    setAiOpen(false);
    setAiPrompt("");
    setAiBusy(false);
    setAiError(null);
    setMoreOpen(false);
    setProjectsLoaded(false);
    const projectRequest = new AbortController();
    const seedProject = composerSeed?.projectId;
    readJson<Project[]>(`/api/internal/${workspaceId}/projects`,(data):data is Project[]=>Array.isArray(data),projectRequest.signal)
      .then((data) => {
        if (projectRequest.signal.aborted) return;
        setProjects(data);
        setProjectId(seedProject
          ? data.find((p) => p.id === seedProject)?.id ?? ""
          : data.find((p) => p.id === (projectId || activeProjectId))?.id ?? data[0]?.id ?? "");
      })
      .catch((error) => {
        if (!projectRequest.signal.aborted) { setProjects([]); setError(error.message); }
      })
      .finally(() => { if (!projectRequest.signal.aborted) setProjectsLoaded(true); });
    void listTaskFieldsAction(workspaceId).then(result=>{if(result.ok)setFields(result.data);else setError(result.error);});
    void listTaskTemplatesAction(workspaceId)
      .then((result) => {
        if (result.ok) {
          setTemplates(result.data.templates);
          setCanManageTemplates(result.data.canManage);
        }
      })
      .catch(() => {});
    setTemplateName("");
    readJson<Label[]>(`/api/internal/${workspaceId}/labels`,(data):data is Label[]=>Array.isArray(data))
      .then((data) => setLabels(data as Label[]))
      .catch((error) => {setLabels([]);setError(error.message);});
    readJson<AssigneeCandidates>(`/api/internal/${workspaceId}/members?for=assign`,(data):data is AssigneeCandidates=>!!data&&typeof data==="object"&&Array.isArray((data as AssigneeCandidates).people))
      .then(setCandidates)
      .catch((error) => {setCandidates(null);setError(error.message);});
    return () => projectRequest.abort();
  }, [composerOpen, composerStatus, composerSeed, workspaceId, activeProjectId]);


  const submitRunning=useRef(false);
  if (!composerOpen) return null;

  const everyone: Candidate[] = candidates
    ? [...candidates.people, ...candidates.sharedAgents, ...(candidates.mine ? [candidates.mine] : [])]
    : [];
  const pick: Pick = squadId ? { kind: "squad", id: squadId } : assigneeIds.length ? { kind: "users", ids: assigneeIds } : { kind: "none" };
  const squad = pick.kind === "squad" ? candidates?.squads.find((one) => one.id === pick.id) ?? null : null;
  const chosen = pick.kind === "users" ? everyone.filter((one) => pick.ids.includes(one.id)) : [];

  function choose(next: Pick) {
    setSquadId(next.kind === "squad" ? next.id : null);
    setAssigneeIds(next.kind === "users" ? next.ids : []);
  }

  function newProject() {
    setProjectComposerOpen(true, (created) => {
      setProjects((current) => [...current, created as Project]);
      setProjectId(created.id);
    });
  }

  function reset() {
    setFieldValues({});setDueDate(null);setReminder(null);setEstimate("");
    setTitle("");setDescription("");setStatus("todo");setPriority(0);setAssigneeIds([]);setSquadId(null);setLabelNames([]);
    setDraftedFrom(null);setBeforeDraft(null);
  }

  async function submit() {
    const project = projectsLoaded ? projects.find((p) => p.id === projectId) : undefined;
    if (!projectsLoaded || !title.trim() || !project || submitRunning.current) return;
    submitRunning.current=true;
    setBusy(true);
    try {
    const result = await createIssueAction(workspaceId, {
      title,
      description,
      status,
      priority,
      assigneeIds: squadId ? [] : assigneeIds,
      labelNames,
      project: project.id,
      dueDate,reminder,fieldValues,
      estimate: estimate.trim() === "" ? null : Number(estimate),
    });

    if (result.ok) {
      // A squad is given the task once it exists; the leader wakes to route it (p06/03).
      if (squadId) {
        const given = await assignSquadAction(workspaceId, result.data.id, squadId);
        if (!given.ok) setError(t(given.error));
      }
      // Pages that opened the composer from a passage use this to drop the task
      // reference exactly where the passage was.
      reset();
      composerSeed?.onCreated?.(result.data);
      if (continueCreating) {
        // The form clears for the next task; say the last one was saved, with a way to open it.
        const created = result.data;
        toast(t("{identifier} created", { identifier: created.identifier }), { label: t("Open"), run: () => openIssue(created.id) });
      } else {
        setComposerOpen(false);
        openIssue(result.data.id, undefined, composerSeed?.preferDocked ? { preferDocked: true } : undefined);
      }
    } else {
      setError(t(result.error));
    }
    }catch{setError(t("Could not save. Retry."));}finally{submitRunning.current=false;setBusy(false);}
  }

  const project = projectsLoaded ? projects.find((p) => p.id === projectId) : undefined;

  async function aiDraft(sentence: string) {
    if (!sentence.trim() || aiBusy) return;
    setAiBusy(true);
    setAiError(null);
    const result = await draftIssueAction(workspaceId, {
      prompt: sentence,
      projectId: projectId || undefined,
    });
    setAiBusy(false);
    if (!result.ok) {
      setAiError(t(result.error));
      return;
    }
    const task = result.data;
    // Redo keeps what the first draft replaced, so Undo still goes back to your own text.
    if (!draftedFrom) setBeforeDraft({ title, description, priority, labelNames });
    setTitle(task.title);
    setDescription(task.description);
    setPriority(task.priority);
    if (task.labels.length > 0) {
      setLabelNames((prev) => [...new Set([...prev, ...task.labels])]);
    }
    setDraftedFrom(sentence.trim());
    setAiOpen(false);
    setAiPrompt("");
  }

  function undoDraft() {
    if (beforeDraft) {
      setTitle(beforeDraft.title);
      setDescription(beforeDraft.description);
      setPriority(beforeDraft.priority);
      setLabelNames(beforeDraft.labelNames);
    }
    setDraftedFrom(null);
    setBeforeDraft(null);
  }

  function applyTemplate(template: TaskTemplate) {
    setTitle(template.title);
    setDescription(template.description);
    setPriority(template.priority);
    setLabelNames(template.labelNames);
    setFieldValues(
      Object.fromEntries(
        Object.entries(template.fieldValues).filter(([id]) => fields.some((field) => field.id === id))
      )
    );
  }

  async function saveTemplate() {
    if (!templateName.trim() || !title.trim() || templateBusy) return;
    setTemplateBusy(true);
    try {
      const result = await createTaskTemplateAction(workspaceId, {
        name: templateName,
        title,
        description,
        priority,
        labelNames,
        fieldValues,
      });
      if (result.ok) {
        setTemplates((current) => [...current, result.data]);
        setTemplateName("");
        setError(null);
      } else setError(result.error);
    } catch {
      setError(t("Could not save. Retry."));
    } finally {
      setTemplateBusy(false);
    }
  }

  async function removeTemplate(template: TaskTemplate) {
    if (!(await confirm(t("Delete the template “{name}”?", { name: template.name }), { action: t("Delete") }))) return;
    const result = await deleteTaskTemplateAction(workspaceId, template.id);
    if (result.ok) setTemplates((current) => current.filter((item) => item.id !== template.id));
    else setError(result.error);
  }

  const q = assigneeQuery;
  const fits = (candidate: Candidate) => matchesOption(q, candidate.name, candidate.note);
  const groups: { title: string; picks: Candidate[] }[] = candidates
    ? [
        { title: t("People"), picks: candidates.people.filter(fits) },
        { title: t("Shared agents"), picks: candidates.sharedAgents.filter(fits) },
        { title: t("Squads"), picks: candidates.squads.filter(fits) },
        { title: t("Only you see this"), picks: candidates.mine && fits(candidates.mine) ? [candidates.mine] : [] },
      ].filter((group) => group.picks.length > 0)
    : [];

  const assigneeChip: ReactNode = squad
    ? <><SquadFace size={18} /><span className="truncate">{squad.name}</span></>
    : chosen.length === 1
      ? <><Face candidate={chosen[0]} size={18} /><span className="truncate">{translateCandidateName(chosen[0], t)}</span></>
      : chosen.length > 1
        ? <><Users size={13} className={CHIP_ICON} /><span className="truncate">{t("{count} assignees", { count: chosen.length })}</span></>
        : <><User size={13} className={CHIP_ICON} />{t("Assignee")}</>;

  return (
    <Modal open={composerOpen} onClose={() => {if(!busy)setComposerOpen(false);}} title={t("New task")} bare
      className="!top-[110px] max-w-[680px] overflow-x-hidden !rounded-[14px] max-[600px]:h-dvh max-[600px]:max-h-dvh max-[600px]:w-screen max-[600px]:max-w-none max-[600px]:rounded-none">
      <fieldset disabled={busy} data-testid="new-task-dialog" className="min-w-0 w-full">
        <div
          className="min-w-0 overflow-x-hidden"
          onKeyDown={(e) => {
            if (!e.defaultPrevented && (e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault();
              void submit();
            }
          }}
        >
          <div className="flex h-12 items-center gap-1.5 pr-2.5 pl-5 text-small text-muted">
            <Menu
              width={260}
              ariaLabel={t("Project")}
              triggerClassName={CHIP}
              trigger={project
                ? <><ProjectIcon color={project.color} icon={project.icon} size={13} /><span className="max-w-52 truncate">{project.name}</span></>
                : <span className="text-faint">{t("Project")}</span>}
            >
              {(close) => (
                <>
                  {projectsLoaded && projects.map((option) => (
                    <MenuItem key={option.id} active={option.id === projectId} onSelect={() => { setProjectId(option.id); close(); }}>
                      <ProjectIcon color={option.color} icon={option.icon} size={13} />
                      {option.name}
                    </MenuItem>
                  ))}
                  <MenuItem onSelect={() => { close(); newProject(); }}>
                    <Plus size={14} className="text-muted" />{t("New project")}
                  </MenuItem>
                </>
              )}
            </Menu>
            <ChevronRight size={12} aria-hidden className="shrink-0 text-border-strong" />
            <span>{t("New task")}</span>
            <span className="flex-1" />
            {aiReady && !aiOpen && (
              <button type="button" onClick={() => setAiOpen(true)} className={TEXT_BUTTON} data-testid="new-task-draft">
                <Sparkles size={14} aria-hidden />{t("Draft")}
              </button>
            )}
            <Menu
              width={280}
              align="right"
              triggerClassName={TEXT_BUTTON}
              trigger={<><FileText size={14} aria-hidden />{t("Template")}</>}
            >
              {(close) => (
                <div data-task-templates className="space-y-1">
                  {templates.length === 0 ? (
                    <div className="px-2 py-1 text-small text-faint">{t("No templates yet.")}</div>
                  ) : (
                    templates.map((template) => (
                      <div key={template.id} className="flex items-center gap-1">
                        <MenuItem onSelect={() => { applyTemplate(template); close(); }}>
                          <span className="min-w-0 flex-1 truncate">{template.name}</span>
                          <span className="shrink-0 text-small text-faint">{t(template.priority ? PRIORITY_META[template.priority].label : "No priority")}</span>
                        </MenuItem>
                        {canManageTemplates ? (
                          <button
                            type="button"
                            aria-label={t("Delete template {name}", { name: template.name })}
                            onClick={() => void removeTemplate(template)}
                            className="shrink-0 rounded p-1 text-faint hover:text-danger"
                          >
                            <Trash2 size={13} />
                          </button>
                        ) : null}
                      </div>
                    ))
                  )}
                  {canManageTemplates ? (
                    <div className="flex gap-1 border-t border-border pt-1.5">
                      <input
                        data-template-name
                        aria-label={t("Template name")}
                        placeholder={t("Template name")}
                        value={templateName}
                        onChange={(event) => setTemplateName(event.target.value)}
                        className="h-[30px] min-w-0 flex-1 rounded-lg border border-border bg-bg px-2.5 text-small text-text placeholder:text-faint focus:border-border-strong focus:outline-none"
                      />
                      <button
                        type="button"
                        data-template-save
                        disabled={templateBusy || !templateName.trim() || !title.trim()}
                        onClick={() => void saveTemplate()}
                        className="h-[30px] rounded-lg border border-border px-2.5 text-small text-muted hover:bg-elevated disabled:opacity-40"
                      >
                        {t("Save draft as template")}
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </Menu>
            <button
              type="button"
              onClick={() => {if(!submitRunning.current)setComposerOpen(false);}}
              aria-label={t("Close")}
              className="inline-flex size-[30px] items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text"
            >
              <X size={15} />
            </button>
          </div>

          <div className="px-5 pt-1 pb-3">
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                  e.preventDefault();e.stopPropagation();
                  void submit();
                }
              }}
              aria-label={t("Task title")}
              placeholder={t("Task title")}
              className="mb-2 block w-full bg-transparent text-title font-semibold leading-[1.4] text-text placeholder:font-medium placeholder:text-faint focus:outline-none"
            />
            {projectsLoaded && projects.length === 0 && (
              <div role="status" className="mb-2">
                <p className="text-small text-danger">{t("A task goes in a project. Create one first.")}</p>
                <button type="button" onClick={newProject} className={`${CHIP} mt-1.5`}>
                  <Plus size={13} className={CHIP_ICON} /> {t("New project")}
                </button>
              </div>
            )}
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              aria-label={t("Description")}
              placeholder={t("Add a description…")}
              rows={3}
              className="block min-h-[72px] w-full resize-none bg-transparent text-body leading-[1.7] text-text placeholder:text-faint focus:outline-none [field-sizing:content] max-h-[40vh]"
            />
          </div>

          {aiOpen && (
            <div className={AID} data-testid="new-task-draft-box">
              <Sparkles size={14} aria-hidden className="shrink-0" />
              <input
                autoFocus
                value={aiPrompt}
                onChange={(event) => setAiPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                    event.preventDefault();event.stopPropagation();
                    void aiDraft(aiPrompt);
                  }
                  if (event.key === "Escape") {event.stopPropagation();setAiOpen(false);}
                }}
                aria-label={t("Describe the task in one sentence")}
                placeholder={t("Describe the task in one sentence")}
                className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint focus:outline-none"
              />
              <button type="button" onClick={() => void aiDraft(aiPrompt)} disabled={!aiPrompt.trim() || aiBusy} className={`${TEXT_BUTTON} !h-6 disabled:opacity-40`}>
                {aiBusy ? <LoaderCircle size={14} className="animate-spin" /> : null}
                {aiBusy ? t("Drafting…") : t("Draft")}
              </button>
              <button type="button" onClick={() => setAiOpen(false)} aria-label={t("Close AI draft")} className={`${TEXT_BUTTON} !h-6 !px-1`}>
                <X size={14} />
              </button>
            </div>
          )}
          {!aiOpen && draftedFrom && (
            <div className={`${AID} min-w-0 max-w-full overflow-hidden`} data-testid="new-task-drafted">
              <Sparkles size={14} aria-hidden className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("Drafted from “{sentence}”", { sentence: draftedFrom })}</span>
              <button type="button" onClick={() => void aiDraft(draftedFrom)} disabled={aiBusy || !aiReady} className={`${TEXT_BUTTON} !h-6 shrink-0 disabled:opacity-40`}>
                {aiBusy ? <LoaderCircle size={14} className="animate-spin" /> : <RotateCcw size={14} aria-hidden />}{t("Redo")}
              </button>
              <button type="button" onClick={undoDraft} className={`${TEXT_BUTTON} !h-6 shrink-0`}>{t("Undo")}</button>
            </div>
          )}
          {aiError && <p role="alert" className="mx-5 mb-2 text-small text-danger">{aiError}</p>}
          {squad && (
            <div className={AID} data-testid="new-task-squad-note">
              <Users size={14} aria-hidden className="shrink-0" />
              <span>{t("{leader} leads {squad}. It reads the task and @mentions the member who should work on it. You review the result.", { leader: squad.note?.replace(/^Leader /, "") ?? "", squad: squad.name })}</span>
            </div>
          )}

          <div className="flex flex-wrap gap-1.5 px-5 pb-3.5" data-testid="new-task-chips">
            <Menu width={180} triggerClassName={CHIP} ariaLabel={t("Status")}
              trigger={<><StatusIcon status={status} size={13} />{t(STATUS_META[status].label)}</>}>
              {(close) => STATUS_ORDER.map((option) => (
                <MenuItem key={option} active={option === status} onSelect={() => { setStatus(option); close(); }}>
                  <StatusIcon status={option} size={13} />
                  {t(STATUS_META[option].label)}
                </MenuItem>
              ))}
            </Menu>

            <Menu width={180} triggerClassName={CHIP} ariaLabel={t("Priority")}
              trigger={priority
                ? <><PriorityIcon priority={priority} size={13} />{t(PRIORITY_META[priority].label)}</>
                : <><Ellipsis size={13} className={CHIP_ICON} />{t("Priority")}</>}>
              {(close) => ([4, 3, 2, 1, 0] as Priority[]).map((option) => (
                <MenuItem key={option} active={option === priority} onSelect={() => { setPriority(option); close(); }}>
                  <PriorityIcon priority={option} size={13} />
                  {t(PRIORITY_META[option].label)}
                </MenuItem>
              ))}
            </Menu>

            <Menu width={320} triggerClassName={CHIP} ariaLabel={t("Assignee")} onOpenChange={(open) => { if (!open) setAssigneeQuery(""); }}
              trigger={<span className="flex min-w-0 items-center gap-1.5" data-testid="new-task-assignee">{assigneeChip}</span>}>
              {(close) => (
                <div data-testid="new-task-assignee-menu">
                  <label className="-mx-1.5 -mt-1.5 mb-1.5 flex h-9 items-center gap-2 border-b border-border px-3.5 text-faint">
                    <Search size={14} aria-hidden className="shrink-0" />
                    <input
                      value={assigneeQuery}
                      onChange={(event) => setAssigneeQuery(event.target.value)}
                      aria-label={t("Assign to…")}
                      placeholder={t("Assign to…")}
                      className="min-w-0 flex-1 bg-transparent text-body text-text placeholder:text-faint focus:outline-none"
                    />
                  </label>
                  {!candidates && <div className="px-2 py-1.5 text-small text-faint">{t("Loading…")}</div>}
                  {groups.map((group, index) => (
                    <Fragment key={group.title}>
                      {index > 0 && <MenuSeparator />}
                      <div className="px-2 pt-1.5 pb-1 text-small text-faint">{group.title}</div>
                      {group.picks.map((candidate) => {
                        const on = candidate.kind === "squad" ? squadId === candidate.id : assigneeIds.includes(candidate.id);
                        return (
                          <MenuItem key={candidate.id} active={on} disabled={candidate.paused} onSelect={() => {
                            close();
                            choose(candidate.kind === "squad" ? { kind: "squad", id: candidate.id } : { kind: "users", ids: [candidate.id] });
                          }}>
                            <span className="-mx-0.5 flex"><Face candidate={candidate} size={20} /></span>
                            <span className="shrink-0">{translateCandidateName(candidate, t)}</span>
                            {candidate.note && <span className="ml-auto min-w-0 truncate pl-3 text-small text-faint">{translateCandidateNote(candidate.note, t)}</span>}
                          </MenuItem>
                        );
                      })}
                    </Fragment>
                  ))}
                  {candidates && !assigneeQuery && <>
                    <MenuSeparator />
                    <MenuItem active={pick.kind === "none"} onSelect={() => { close(); choose({ kind: "none" }); }}>
                      <UserX size={16} className="text-muted" />{t("Unassigned")}
                    </MenuItem>
                  </>}
                  {candidates && assigneeQuery && groups.length === 0 && <div className="px-2 py-1.5 text-small text-faint">{t("No matches")}</div>}
                </div>
              )}
            </Menu>

            <Menu width={220} triggerClassName={CHIP} ariaLabel={t("Labels")} onOpenChange={(open) => { if (!open) setLabelQuery(""); }}
              trigger={<>
                <Tag size={13} className={CHIP_ICON} />
                {labelNames.length === 0 ? t("Labels") : <span className="truncate">{labelNames.length === 1 ? labelNames[0] : t("{count} labels", { count: labelNames.length })}</span>}
              </>}>
              {() => (
                <>
                  <label className="-mx-1.5 -mt-1.5 mb-1.5 flex h-9 items-center gap-2 border-b border-border px-3.5 text-faint">
                    <Search size={14} aria-hidden className="shrink-0" />
                    <input value={labelQuery} onChange={(e) => setLabelQuery(e.target.value)} aria-label={t("Search options")} placeholder={t("Labels…")}
                      className="min-w-0 flex-1 bg-transparent text-body text-text placeholder:text-faint focus:outline-none" />
                  </label>
                  {labels.filter(label=>matchesOption(labelQuery,label.name)).map((label) => {
                    const on = labelNames.includes(label.name);
                    return (
                      <MenuItem key={label.id} active={on} onSelect={() => {
                        setLabelNames((names) => on ? names.filter((n) => n !== label.name) : [...names, label.name]);
                      }}>
                        <LabelPill name={label.name} color={label.color} small />
                      </MenuItem>
                    );
                  })}
                  {labels.length === 0 && (
                    <div className="px-2 py-1.5 text-small text-faint">{t("No labels yet — create some in Settings.")}</div>
                  )}
                </>
              )}
            </Menu>

            <DuePicker value={dueDate} reminder={reminder} onSave={async(date,next)=>{setDueDate(date);setReminder(next);return true;}} triggerClassName={CHIP} label={t("Due")}
              triggerContent={<><Calendar size={13} className={CHIP_ICON} />{dueDate ? <span className="tabular-nums">{dueDate}</span> : t("Due")}</>} />

            <button type="button" onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen}
              className={`${CHIP} border-dashed text-faint`} data-testid="new-task-more">
              <Plus size={13} className="text-faint" />{t("More properties")}
            </button>
          </div>

          {moreOpen && (
            <div className="mx-5 mb-3.5 grid grid-cols-2 gap-x-3 gap-y-2 text-small text-muted" data-testid="new-task-more-properties">
              <label className="flex flex-col gap-1">{t("Effort (points)")}
                <input aria-label={t("Effort (points)")} placeholder={t("e.g. 1 ≈ an hour, 3 ≈ a day")} data-task-estimate type="number" min="0" step="1" value={estimate} onChange={event=>setEstimate(event.target.value)}
                  className="h-[30px] rounded-lg border border-border bg-bg px-2.5 text-body text-text focus:border-border-strong focus:outline-none"/>
              </label>
              {fields.map(field=><label key={field.id} className="flex flex-col gap-1">{field.name}{field.type==="select"
                ?<select disabled={busy} value={fieldValues[field.id]??""} onChange={e=>setFieldValues(old=>({...old,[field.id]:e.target.value}))} className="h-[30px] rounded-lg border border-border bg-bg px-2 text-body text-text"><option value=""/>{field.options.map(option=><option key={option}>{option}</option>)}</select>
                :<input disabled={busy} type={field.type==="checkbox"?"checkbox":field.type==="number"?"number":field.type==="date"?"date":"text"} checked={fieldValues[field.id]==="1"} value={fieldValues[field.id]??""} onChange={e=>setFieldValues(old=>({...old,[field.id]:field.type==="checkbox"?(e.target.checked?"1":""):e.target.value}))} className={field.type==="checkbox"?"size-4 self-start":"h-[30px] rounded-lg border border-border bg-bg px-2.5 text-body text-text"}/>}</label>)}
            </div>
          )}
          {Object.keys(fieldValues).some(id=>!fields.some(field=>field.id===id))&&<p role="alert" className="mx-5 mb-2 text-small text-danger">{t("Some saved properties are no longer available.")} <button type="button" onClick={()=>setFieldValues(old=>Object.fromEntries(Object.entries(old).filter(([id])=>fields.some(field=>field.id===id))))} className="underline">{t("Remove unavailable properties")}</button></p>}

          <div className="flex items-center gap-2 border-t border-border-soft py-3 pr-4 pl-5">
            {error && <span role="alert" className="min-w-0 truncate text-small text-danger">{t(error)}</span>}
            <span className="flex-1" />
            <label className="inline-flex cursor-pointer items-center gap-2 text-small text-muted">
              <input type="checkbox" role="switch" checked={continueCreating} onChange={event=>setContinueCreating(event.target.checked)} className="peer sr-only"/>
              <span aria-hidden className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-focus-ring ${continueCreating ? "bg-control-accent" : "bg-border-strong"}`}>
                <span className={`absolute top-0.5 size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,.2)] transition-[left] ${continueCreating ? "left-[14px]" : "left-0.5"}`} />
              </span>
              {t("Create and continue")}
            </label>
            <span className="w-2" />
            <button type="button" onClick={() => {if(!submitRunning.current)setComposerOpen(false);}} className="inline-flex h-[30px] items-center rounded-lg px-3 text-small text-muted transition-colors hover:bg-elevated hover:text-text">{t("Cancel")}</button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!title.trim() || !project || busy}
              title={title.trim() ? `${modifier}↵` : t("Task title")}
              data-testid="new-task-create"
              className="inline-flex h-[30px] items-center gap-1.5 rounded-lg bg-accent px-3 text-small font-medium text-white transition-colors hover:bg-accent-hover disabled:border disabled:border-border disabled:bg-surface disabled:text-faint"
            >
              {busy && <LoaderCircle size={14} className="animate-spin" />}
              {t("Create task")}
            </button>
          </div>
        </div>
      </fieldset>
    </Modal>
  );
}
