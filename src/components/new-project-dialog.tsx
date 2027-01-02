"use client";

import { useDraft } from "@/lib/ui/draft-store";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Pencil, User, Users } from "lucide-react";
import { createProjectAction, projectKeysAction } from "@/app/actions";
import { useUI } from "@/components/ui-context";
import { useT } from "@/components/i18n-context";
import { DialogFrame, DIALOG_TEXT_BTN } from "@/components/ui/dialog-frame";
import { PRIMARY_BTN } from "@/components/ui/page-head";
import { Menu, MenuItem } from "@/components/menu";
import { DuePicker } from "@/components/ui/due-picker";
import { AssigneeAvatar } from "@/components/issue-table";
import { ProjectIcon } from "@/components/icons";
import { ProjectStatusGlyph } from "@/components/project-meta";
import { PROJECT_PHASES, type ProjectProperties } from "@/lib/project-overview-details";
import { projectKeyError, suggestProjectKey } from "@/lib/project-key";
import type { Member } from "@/lib/issues";

type Status = Exclude<ProjectProperties["status"], null>;
const CHIP = "inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-[9px] text-small text-text transition-colors hover:bg-active [&>svg]:size-3.5 [&>svg]:text-muted";
const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text";

/**
 * design-final p08/02, New project: the name with its icon, a short summary, then status, lead,
 * members and target date as chips; the footer says which task prefix the project's tasks get
 * ("MICRO, like MICRO-1") and Customize lets the person type another, 2 to 10 characters.
 */
export function NewProjectDialog({ workspaceId, members, currentUserId, membersSeeAllTasks = true }: {
  workspaceId: string;
  /** The workspace's people, for Lead and Members. */
  members: Member[];
  currentUserId: string;
  membersSeeAllTasks?: boolean;
}) {
  const t = useT();
  const { projectComposerOpen, setProjectComposerOpen, projectComposerOnCreated } = useUI();
  const router = useRouter();
  const [name, setName] = useDraft("create-new-project-dialog.tsx", "name", "");
  const [description, setDescription] = useDraft("create-new-project-dialog.tsx", "description", "");
  const [status, setStatus] = useState<Status>("planned");
  const [leadId, setLeadId] = useState<string>(currentUserId);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [targetDate, setTargetDate] = useState<string | null>(null);
  const [taken, setTaken] = useState<string[]>([]);
  const [customKey, setCustomKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!projectComposerOpen) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the form resets each time the dialog opens
    setError(null);
    setBusy(false);
    setStatus("planned");
    setLeadId(currentUserId);
    setMemberIds([]);
    setTargetDate(null);
    setCustomKey(null);
    void projectKeysAction(workspaceId).then((result) => { if (result.ok) setTaken(result.data); });
  }, [projectComposerOpen, workspaceId, currentUserId]);

  if (!projectComposerOpen) return null;
  const key = customKey ?? suggestProjectKey(name.trim(), taken);
  const keyProblem = customKey !== null ? projectKeyError(customKey) ?? (taken.includes(customKey) ? "Another project already uses this prefix" : null) : null;
  const lead = members.find((person) => person.id === leadId);
  const chosen = members.filter((person) => memberIds.includes(person.id));

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed || busy || keyProblem) return;
    setBusy(true);
    const result = await createProjectAction(workspaceId, { name: trimmed, description, key, status, targetDate, leadId, memberIds });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setName(""); setDescription("");
    setProjectComposerOpen(false);
    // Opened from the Agent composer: hand the project back so the draft stays put
    // instead of jumping to the new project's overview.
    if (projectComposerOnCreated) {
      projectComposerOnCreated(result.data);
      router.refresh();
      return;
    }
    router.push(`/${workspaceId}/projects/${result.data.id}`);
  }

  const renderExample = (template: string, example: string) => {
    const [before, after = ""] = template.split("\u0000");
    return <>{before}<span className="font-mono tabular-nums whitespace-nowrap">{example}</span>{after}</>;
  };

  const footer = <>
    <span data-testid="new-project-prefix" className="flex min-w-0 items-center gap-2 text-small text-faint">
      {customKey === null ? <>
        <span>{t("Task prefix")} <b className="font-mono font-medium tabular-nums whitespace-nowrap text-text">{key}</b>{renderExample(t(", like {example}", { example: "\u0000" }), `${key}-1`)}</span>
        <button type="button" onClick={() => setCustomKey(key)} className={DIALOG_TEXT_BTN}><Pencil aria-hidden />{t("Customize")}</button>
      </> : <>
        <label className="flex items-center gap-1.5">{t("Task prefix")}
          <input autoFocus aria-label={t("Task prefix")} value={customKey} maxLength={10}
            onChange={(event) => setCustomKey(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
            className="h-7 w-[104px] rounded-[7px] border border-border-strong bg-bg px-2 font-mono text-small font-semibold tabular-nums whitespace-nowrap text-text outline-none" />
        </label>
        {keyProblem ? <span role="alert" className="truncate text-danger">{t(keyProblem)}</span> : <span className="text-faint">{renderExample(t("like {example}", { example: "\u0000" }), `${customKey}-1`)}</span>}
      </>}
    </span>
    <span className="flex-1" />
    <button type="button" onClick={() => setProjectComposerOpen(false)} className={GHOST_BTN}>{t("Cancel")}</button>
    <button type="button" data-testid="new-project-create" onClick={() => void submit()} disabled={!name.trim() || busy || Boolean(keyProblem)}
      className={`${PRIMARY_BTN} disabled:opacity-40`}>{t("Create project")}</button>
  </>;

  return (
    <DialogFrame onClose={() => { if (!busy) setProjectComposerOpen(false); }} from={t("New project")} width={600} top={150} footer={footer}>
      <div data-testid="new-project-dialog" className="-mx-5 -mb-4 flex flex-col"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}>
        <div className="mx-5 mb-1.5 mt-1 flex items-center gap-2.5">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-[9px] border border-border">
            <ProjectIcon color="#4cb782" size={18} />
          </span>
          <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder={t("Project name")} aria-label={t("Project name")}
            className="min-w-0 flex-1 bg-transparent text-title font-semibold text-text outline-none placeholder:text-faint" />
        </div>
        <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} placeholder={t("Add a short summary…")} aria-label={t("Summary")}
          className="mx-5 mb-2 min-h-[52px] resize-none bg-transparent text-body text-text outline-none placeholder:text-faint" />
        <div className="flex flex-wrap items-center gap-1.5 px-5 pb-3.5">
          <Menu ariaLabel={t("Project status")} width={180} triggerClassName={CHIP}
            trigger={<><ProjectStatusGlyph status={status} />{t(PROJECT_PHASES[status])}</>}>
            {(close) => (Object.entries(PROJECT_PHASES) as [Status, string][]).map(([value, label]) => (
              <MenuItem key={value} active={status === value} onSelect={() => { setStatus(value); close(); }}>
                <ProjectStatusGlyph status={value} />{t(label)}
              </MenuItem>
            ))}
          </Menu>
          <Menu ariaLabel={t("Lead")} width={220} triggerClassName={CHIP}
            trigger={leadId === currentUserId || !lead ? <><User aria-hidden />{t("Lead")}</> : <><AssigneeAvatar displayName={lead.displayName} avatar={lead.avatar} size={16} />{lead.displayName}</>}>
            {(close) => members.map((person) => (
              <MenuItem key={person.id} active={leadId === person.id} onSelect={() => { setLeadId(person.id); close(); }}>
                <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={16} />
                <span className="min-w-0 flex-1 truncate">{person.id === currentUserId ? t("You") : person.displayName}</span>
              </MenuItem>
            ))}
          </Menu>
          <Menu ariaLabel={t("Members")} width={220} triggerClassName={CHIP}
            trigger={chosen.length ? <><span className="flex -space-x-1">{chosen.slice(0, 3).map((person) => <AssigneeAvatar key={person.id} displayName={person.displayName} avatar={person.avatar} size={16} />)}</span><span className="tabular-nums">{chosen.length}</span></> : <><Users aria-hidden />{t("Members")}</>}>
            {() => members.filter((person) => person.id !== currentUserId).map((person) => {
              const on = memberIds.includes(person.id);
              return (
                <MenuItem key={person.id} active={on} onSelect={() => setMemberIds(on ? memberIds.filter((id) => id !== person.id) : [...memberIds, person.id])}>
                  <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={16} />
                  <span className="min-w-0 flex-1 truncate">{person.displayName}</span>
                  {on && <Check size={13} className="text-muted" aria-hidden />}
                </MenuItem>
              );
            })}
          </Menu>
          <DuePicker label={t("Target date")} showReminder={false} value={targetDate} reminder={null} triggerClassName={`${CHIP} tabular-nums`}
            onSave={async (date) => { setTargetDate(date); return true; }} />
          {/* Who can see a project follows the workspace's setting; a project has no visibility of its own yet. */}
          {/* Plain text, not a chip: there is nothing to choose yet, so it must not look clickable. */}
          <span
            className="inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap px-1 text-small text-faint [&>svg]:size-3.5"
            title={membersSeeAllTasks ? t("Everyone in the workspace can see this project") : t("Only project members and workspace admins can see this project")}
          >
            <Users aria-hidden />
            {membersSeeAllTasks ? t("Visible to the whole workspace") : t("Visible to project members")}
          </span>
        </div>
        {error && <p role="alert" className="mx-5 pb-3 text-small text-danger">{t(error)}</p>}
      </div>
    </DialogFrame>
  );
}
