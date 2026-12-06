"use client";

import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Bot, ChevronDown, ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { Menu, MenuItem } from "@/components/menu";
import { Markdown } from "@/components/markdown";
import { AiEditPanel } from "@/components/ai-assist";
import { DialogFrame } from "@/components/ui/dialog-frame";
import { FadedPreview } from "@/components/ui/faded-preview";
import { PRIMARY_BTN } from "@/components/ui/page-head";
import { useLocale, useT } from "@/components/i18n-context";
import { useUIActions } from "@/components/ui-context";
import { addOverviewCommentAction } from "@/app/actions";
import { deleteProjectUpdate, editProjectUpdate, postProjectOverviewUpdate, projectUpdatesAction } from "@/app/project-overview-actions";
import { agoWords } from "@/lib/format";
import type { OverviewComment } from "@/lib/issues";
import { PROJECT_HEALTH, type ProjectHealth, type ProjectUpdate } from "@/lib/project-overview-details";

/** design-final p03: the health dot and its label colour. */
export const HEALTH_DOT = { on_track: "#4cb782", at_risk: "#f2c94c", off_track: "#f2994a" } as const;
const HEALTH_TEXT = { on_track: "text-[#17694a]", at_risk: "text-[#8a6d0b]", off_track: "text-[#a9541a]" } as const;
const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text";
const TEXT_BTN = "inline-flex h-7 items-center gap-1.5 rounded-[7px] px-1.5 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
// Annotation p03-2 (2026-12-05): as in 3.0.0, the update starts folded to a faded preview
// of about two lines and opens in place; the composer opens under it and can post a comment.
const FOLDED_HEIGHT = 52;

export type ProjectUpdateControls = { start: () => void };

function HealthLabel({ health }: { health: ProjectHealth }) {
  const t = useT();
  return <span data-testid="project-update-health" className={`inline-flex shrink-0 items-center gap-1.5 text-small font-medium ${HEALTH_TEXT[health]}`}>
    <i aria-hidden className="inline-block size-[7px] rounded-full" style={{ background: HEALTH_DOT[health] }} />{t(PROJECT_HEALTH[health])}
  </span>;
}

function Byline({ update }: { update: ProjectUpdate }) {
  const locale = useLocale();
  return <span className="inline-flex min-w-0 items-center gap-1.5 text-small font-normal text-faint">
    {update.name && <AssigneeAvatar displayName={update.name} avatar={update.avatar} size={18} />}
    <span className="truncate">{update.name ? `${update.name} · ` : ""}
      <time dateTime={update.createdAt} title={new Date(update.createdAt).toLocaleString(locale)} suppressHydrationWarning>{agoWords(update.createdAt, locale)}</time>
    </span>
  </span>;
}

export function ProjectLatestUpdate({ workspaceId, projectId, latest, canEdit, canManage, canComment = false, viewerId, aiReady, controlsRef, onCommentPosted }: {
  workspaceId: string; projectId: string; latest: ProjectUpdate | null; canEdit: boolean;
  canManage: boolean; canComment?: boolean; viewerId: string; aiReady: boolean;
  /** A comment posted from the composer opens the overview's comment thread. */
  onCommentPosted?: (comments: OverviewComment[]) => void;
  /** The project header's "…" menu opens the composer through this. */
  controlsRef?: Ref<ProjectUpdateControls>;
}) {
  const t = useT();
  const { confirm } = useUIActions();
  const [current, setCurrent] = useState(latest);
  useEffect(() => {
    // Navigation can refresh the server's latest update without remounting this block.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCurrent(latest);
  }, [latest]);
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [folded, setFolded] = useState(true);
  const [writing, setWriting] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [mode, setMode] = useState<"update" | "comment">("update");
  const [body, setBody] = useState("");
  const [health, setHealth] = useState<ProjectHealth>("on_track");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [all, setAll] = useState<ProjectUpdate[] | null>(null);
  const author = current?.authorId === viewerId;
  const canDelete = canEdit && (author || canManage);

  function start(update?: ProjectUpdate) {
    setEditing(update?.id ?? null);
    setWriting(true);
    setMode("update");
    setError(null);
    setAiOpen(false);
    setHealth(update?.health ?? current?.health ?? "on_track");
    setBody(update?.body ?? "");
  }
  useImperativeHandle(controlsRef, () => ({ start: () => { if (canEdit) start(); } }));

  function finish() {
    setWriting(false);
    setEditing(null);
    setBody("");
    setAiOpen(false);
  }

  async function publish() {
    if (!canEdit || busy || !body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "comment") {
        const posted = await addOverviewCommentAction(workspaceId, projectId, body.trim());
        if (!posted.ok) { setError(posted.error); return; }
        finish();
        onCommentPosted?.(posted.data);
        return;
      }
      const result = editing
        ? await editProjectUpdate(workspaceId, projectId, editing, health, body)
        : await postProjectOverviewUpdate(workspaceId, projectId, health, body);
      if (!result.ok) { setError(result.error); return; }
      setCurrent(result.data);
      finish();
      setFolded(true);
    } catch { setError("Could not save. Retry."); }
    finally { setBusy(false); }
  }

  async function remove(update: ProjectUpdate) {
    if (!canDelete || busy || !await confirm(t("Delete this project update?"), { action: t("Delete update"), tone:"danger" })) return;
    setBusy(true);
    setError(null);
    try {
      const result = await deleteProjectUpdate(workspaceId, projectId, update.id);
      if (!result.ok) { setError(result.error); return; }
      setCurrent(result.data);
      finish();
    } catch { setError("Could not save. Retry."); }
    finally { setBusy(false); }
  }

  async function openAll() {
    setError(null);
    const result = await projectUpdatesAction(workspaceId, projectId);
    if (result.ok) setAll(result.data); else setError(result.error);
  }

  if (!current && !canEdit) return null;
  const heading = "mb-2.5 flex min-w-0 items-center gap-2 text-body font-semibold text-text";
  const commenting = mode === "comment";

  const composer = writing && (
    // design-final p03/02 drew the composer; it opens under the latest update (3.0.0).
    <div data-testid="project-update-composer" className="min-w-0">
      {(editing || !current) && <h2 className={heading}>{t(editing ? "Edit update" : "New update")}</h2>}
      <form onSubmit={(event) => { event.preventDefault(); void publish(); }}
        className="rounded-xl border border-border-strong px-3.5 pb-2 pt-3 shadow-[0_0_0_3px_var(--color-active)]">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {!editing && canComment && (
            <div role="group" aria-label={t("Post type")} className="inline-flex gap-px rounded-lg bg-elevated p-0.5">
              {(["update", "comment"] as const).map((value) => (
                <button key={value} type="button" aria-pressed={mode === value} disabled={busy}
                  onClick={() => { setMode(value); setError(null); setAiOpen(false); input.current?.focus(); }}
                  className={`inline-flex h-[26px] items-center rounded-md px-2.5 text-small ${mode === value ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted hover:text-text"}`}>
                  {t(value === "update" ? "Update" : "Comment")}
                </button>
              ))}
            </div>
          )}
          {!commenting && <div role="radiogroup" aria-label={t("Update status")} className="inline-flex gap-px rounded-lg bg-elevated p-0.5">
            {(Object.keys(PROJECT_HEALTH) as ProjectHealth[]).map((value) => (
              <button key={value} type="button" role="radio" aria-checked={health === value} disabled={busy} onClick={() => setHealth(value)}
                className={`inline-flex h-[26px] items-center gap-1.5 rounded-md px-2.5 text-small ${health === value ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted hover:text-text"}`}>
                <i aria-hidden className="inline-block size-1.5 rounded-full" style={{ background: HEALTH_DOT[value] }} />{t(PROJECT_HEALTH[value])}
              </button>
            ))}
          </div>}
        </div>
        <textarea ref={input} autoFocus disabled={busy} aria-label={t(commenting ? "Comment" : "Project update")}
          placeholder={t(commenting ? "Leave a comment…" : "What changed since the last update?")}
          rows={1} maxLength={commenting ? 5000 : 12000} value={body} onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void publish(); } }}
          className="block min-h-[25px] w-full resize-none bg-transparent text-body leading-[1.75] text-text outline-none [field-sizing:content] placeholder:text-faint" />
        <div className="-mx-1.5 mt-3 flex items-center gap-2">
          {aiReady && !commenting ? <button type="button" className={TEXT_BTN} aria-expanded={aiOpen} onClick={() => setAiOpen(!aiOpen)}>
            <Bot aria-hidden />{t("Write with My agent")}
          </button> : <span />}
          <span className="flex-1" />
          <button type="button" disabled={busy} onClick={() => { setError(null); finish(); }} className={GHOST_BTN}>{t("Cancel")}</button>
          <button type="submit" data-testid="project-update-post" disabled={busy || !body.trim()} className={`${PRIMARY_BTN} disabled:opacity-40`}>
            {t(editing ? "Save changes" : commenting ? "Post comment" : "Post update")}
          </button>
        </div>
      </form>
      {aiOpen && <AiEditPanel inline workspaceId={workspaceId} x={0} y={0}
        target={{mode:"document",text:body,allowContinue:true,allowTasks:false,acceptLabel:t("Apply")}}
        onClose={() => setAiOpen(false)} onAccept={(text) => { setBody(text); setAiOpen(false); }} />}
    </div>
  );

  if (!current && writing) return <section aria-label={t("New update")} className="min-w-0">{composer}
    {error && <p role="alert" className="mt-1 text-small text-danger">{t(error)}</p>}</section>;
  if (editing) return <section aria-label={t("Edit update")} className="min-w-0">{composer}
    {error && <p role="alert" className="mt-1 text-small text-danger">{t(error)}</p>}</section>;

  if (!current) return (
    <section data-testid="project-update-empty" aria-label={t("Latest update")} className="min-w-0">
      <h2 className={heading}>{t("Latest update")}</h2>
      <button type="button" onClick={() => start()}
        className="-mx-2 flex h-9 w-[calc(100%+16px)] items-center gap-2.5 rounded-lg px-2 text-body text-faint transition-colors hover:bg-active hover:text-text">
        <Plus size={16} aria-hidden />{t("Write the first update")}
      </button>
    </section>
  );

  return (
    <section data-testid="project-latest-update" data-folded={folded ? "" : undefined} aria-label={t("Latest update")} className="flex min-w-0 flex-col gap-3">
      <div>
      <div className={heading}>
        <h2 className="m-0 shrink-0 text-body font-semibold">
          <button type="button" data-testid="project-update-toggle" aria-expanded={!folded} aria-controls={id} onClick={() => setFolded(!folded)}
            className="group/fold inline-flex items-center gap-1.5 rounded">
            {t("Latest update")}{folded ? <ChevronRight size={12} aria-hidden className="text-faint" /> : <ChevronDown size={12} aria-hidden className="text-faint" />}
          </button>
        </h2>
        <HealthLabel health={current.health} />
        <Byline update={current} />
        <span className="flex-1" />
        {canEdit && <Menu ariaLabel={t("Update actions")} width={190} align="right"
          trigger={<MoreHorizontal size={15} aria-hidden />} triggerClassName="grid size-6 place-items-center rounded-md font-normal text-faint opacity-0 transition-opacity hover:bg-active hover:text-text focus-visible:opacity-100 [section:hover_&]:opacity-100 aria-expanded:opacity-100">
          {(close) => <>
            <MenuItem disabled={busy} onSelect={() => { close(); start(); }}>{t("Write a project update")}</MenuItem>
            {author && <MenuItem disabled={busy} onSelect={() => { close(); start(current); }}>{t("Edit update")}</MenuItem>}
            {canDelete && <MenuItem danger disabled={busy} onSelect={() => { close(); void remove(current); }}>{t("Delete update")}</MenuItem>}
          </>}
        </Menu>}
        <button type="button" data-testid="project-updates-all" onClick={() => void openAll()}
          className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1 text-small font-normal text-muted transition-colors hover:text-text">
          {t("All updates")}<ChevronRight size={13} aria-hidden />
        </button>
      </div>
      {/* Folded, a click on the preview opens it; the preview itself is inert until then. */}
      <div id={id} data-overview-typography className={`text-body ${folded ? "cursor-pointer" : ""}`}
        onClick={folded ? () => setFolded(false) : undefined}>
        <FadedPreview folded={folded} height={FOLDED_HEIGHT}><Markdown source={current.body} /></FadedPreview>
      </div>
      </div>
      {composer}
      {error && <p role="alert" className="mt-1 text-small text-danger">{t(error)}</p>}
      {all && <DialogFrame onClose={() => setAll(null)} from={t("Project")} title={t("All updates")} width={640}>
        <ol data-testid="project-updates-list" className="flex flex-col">
          {all.map((update) => (
            <li key={update.id} className="flex flex-col gap-1.5 border-t border-border py-3 first:border-t-0 first:pt-0">
              <div className="flex min-w-0 items-center gap-2"><HealthLabel health={update.health} /><Byline update={update} /></div>
              <div data-overview-typography className="text-body"><Markdown source={update.body} /></div>
            </li>
          ))}
        </ol>
      </DialogFrame>}
    </section>
  );
}
