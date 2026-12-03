"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Activity, ChevronDown, ChevronRight, Link2, MoreHorizontal, MousePointer2, SquarePen } from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { Menu, MenuItem } from "@/components/menu";
import { Markdown } from "@/components/markdown";
import { AiEditPanel } from "@/components/ai-assist";
import { FadedPreview } from "@/components/ui/faded-preview";
import { useLocale, useT } from "@/components/i18n-context";
import { useUIActions } from "@/components/ui-context";
import { addOverviewCommentAction } from "@/app/actions";
import { deleteProjectUpdate, editProjectUpdate, postProjectOverviewUpdate } from "@/app/project-overview-actions";
import { timeAgo } from "@/lib/format";
import { documentLinkHref } from "@/lib/markdown";
import type { OverviewComment } from "@/lib/issues";
import { PROJECT_HEALTH, type ProjectHealth, type ProjectUpdate } from "@/lib/project-overview-details";

const HEALTH_COLOR = {on_track:"text-emerald-700",at_risk:"text-amber-700",off_track:"text-red-700"} as const;
const PILL = "inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-full border border-border bg-bg px-2.5 text-small font-medium text-text hover:bg-elevated disabled:opacity-50";

export function ProjectLatestUpdate({ workspaceId, projectId, latest, canEdit, canManage, viewerId, aiReady, onCommentPosted }: {
  workspaceId: string; projectId: string; latest: ProjectUpdate | null; canEdit: boolean;
  canManage: boolean; viewerId: string; aiReady: boolean;
  onCommentPosted?: (comments: OverviewComment[]) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { confirm } = useUIActions();
  const id = useId();
  const [current, setCurrent] = useState(latest);
  useEffect(() => {
    // Navigation can refresh the server's latest update without remounting this card.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCurrent(latest);
  }, [latest]);
  const [folded, setFolded] = useState(true);
  const [writing, setWriting] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [mode, setMode] = useState<"update" | "comment">("update");
  const [updateBody, setUpdateBody] = useState("");
  const [commentBody, setCommentBody] = useState("");
  const [health, setHealth] = useState<ProjectHealth>("on_track");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const body = mode === "update" ? updateBody : commentBody;
  const setBody = mode === "update" ? setUpdateBody : setCommentBody;
  const author = current?.authorId === viewerId;
  const canDelete = canEdit && (author || canManage);

  function start(update?: ProjectUpdate) {
    setEditing(update?.id ?? null);
    setWriting(true);
    setMode("update");
    setError(null);
    setAiOpen(false);
    setLink(null);
    setHealth(update?.health ?? "on_track");
    if (update) setUpdateBody(update.body);
  }

  function finish() {
    setWriting(false);
    setEditing(null);
    setUpdateBody("");
    setCommentBody("");
    setAiOpen(false);
    setLink(null);
  }

  async function publish() {
    if (!canEdit || busy || !body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "comment") {
        const result = await addOverviewCommentAction(workspaceId, projectId, body.trim());
        if (!result.ok) { setError(result.error); return; }
        finish();
        onCommentPosted?.(result.data);
        return;
      }
      const result = editing
        ? await editProjectUpdate(workspaceId, projectId, editing, health, body)
        : await postProjectOverviewUpdate(workspaceId, projectId, health, body);
      if (!result.ok) { setError(result.error); return; }
      setCurrent(result.data);
      finish();
      if (!editing) setFolded(true);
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
      setFolded(true);
    } catch { setError("Could not save. Retry."); }
    finally { setBusy(false); }
  }

  if (!current && !canEdit) return null;
  if (!current && !writing) return <div data-testid="project-update-empty" className="mb-5 flex min-h-14 items-center justify-center rounded-lg border border-border bg-surface px-3 py-2">
    <button type="button" onClick={() => start()}
      className="inline-flex items-center justify-center gap-2 rounded-md px-2 py-1.5 text-small font-medium text-muted hover:bg-elevated hover:text-text">
      <SquarePen size={15} aria-hidden />{t("Write first project update")}
    </button>
  </div>;

  return <section data-testid="project-latest-update" aria-label={t("Latest update")} className="mb-5 min-w-0">
    {current && !editing && <div className={`rounded-lg border border-border bg-surface px-3 py-2 ${writing ? "mb-2" : ""}`}>
      <button type="button" aria-expanded={!folded} aria-controls={id} onClick={() => setFolded((value) => !value)}
        className="-ml-1 mb-1 inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-small font-medium text-muted hover:bg-elevated hover:text-text">
        {t("Latest update")}{folded ? <ChevronRight size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
      </button>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-small text-muted">
        <span className={`inline-flex items-center gap-1.5 font-medium ${HEALTH_COLOR[current.health]}`}>
          <Activity size={14} aria-hidden />{t(PROJECT_HEALTH[current.health])}
        </span>
        {current.name && <span className="flex min-w-0 items-center gap-1.5">
          <AssigneeAvatar displayName={current.name} avatar={current.avatar} size={17} />
          <span className="truncate">{current.name}</span>
        </span>}
        <time dateTime={current.createdAt} title={new Date(current.createdAt).toLocaleString(locale)} suppressHydrationWarning
          className="whitespace-nowrap text-caption text-faint">{timeAgo(current.createdAt, locale)}</time>
        {canEdit && <Menu ariaLabel={t("Update actions")} width={190} align="right" className="ml-auto"
          trigger={<MoreHorizontal size={15} aria-hidden />} triggerClassName="rounded p-1 hover:bg-elevated">
          {(close) => <>
            <MenuItem disabled={busy} onSelect={() => { close(); start(); }}>{t("Write a project update")}</MenuItem>
            {author && <MenuItem disabled={busy} onSelect={() => { close(); start(current); }}>{t("Edit update")}</MenuItem>}
            {canDelete && <MenuItem danger disabled={busy} onSelect={() => { close(); void remove(current); }}>{t("Delete update")}</MenuItem>}
          </>}
        </Menu>}
      </div>
      <div id={id} className="mt-1">
        <FadedPreview folded={folded} height={100}><Markdown source={current.body} /></FadedPreview>
      </div>
    </div>}
    {writing && <div data-testid="project-update-composer" className="rounded-xl border border-border bg-bg p-3 shadow-sm">
      <form ref={form} onSubmit={(event) => { event.preventDefault(); void publish(); }}>
        <div className="flex flex-wrap items-center gap-2">
          {editing ? <span className="px-1 text-small font-medium text-text">{t("Edit update")}</span> : (
            <div role="group" aria-label={t("Post type")} className="inline-flex rounded-full bg-elevated p-0.5">
              {(["comment", "update"] as const).map((value) => <button key={value} type="button" disabled={busy} aria-pressed={mode === value}
                onClick={() => { setMode(value); setError(null); setAiOpen(false); setLink(null); }}
                className={`rounded-full px-2.5 py-1 text-small ${mode === value ? "bg-bg font-medium text-text shadow-sm" : "text-muted hover:text-text"}`}>
                {t(value === "comment" ? "Comment" : "Update")}
              </button>)}
            </div>
          )}
          {mode === "update" && <Menu ariaLabel={t("Update status")} width={145}
            trigger={<span className={`flex items-center gap-1.5 ${HEALTH_COLOR[health]}`}><Activity size={14} />{t(PROJECT_HEALTH[health])}</span>}
            triggerClassName={PILL}>
            {(close) => Object.entries(PROJECT_HEALTH).map(([value, label]) => <MenuItem key={value} active={value === health} disabled={busy}
              onSelect={() => { setHealth(value as ProjectHealth); close(); }}>{t(label)}</MenuItem>)}
          </Menu>}
        </div>
        <textarea autoFocus disabled={busy} aria-label={t(mode === "update" ? "Project update" : "Comment")}
          placeholder={t(mode === "update" ? "Write a project update…" : "Leave a comment…")} rows={4} maxLength={mode === "update" ? 12000 : 5000}
          value={body} onChange={(event) => setBody(event.target.value)}
          className="mt-2 w-full resize-y rounded-md bg-transparent px-1 py-2 text-body text-text outline-none placeholder:text-faint" />
        {link !== null && <div className="mb-2 flex min-w-0 items-center gap-1">
          <input autoFocus aria-label={t("Web address")} placeholder="https://" value={link} onChange={(event) => setLink(event.target.value)}
            className="min-w-0 flex-1 rounded border border-border px-2 py-1 text-small" />
          <button type="button" className={PILL} disabled={!documentLinkHref(link)} onClick={() => {
            const href = documentLinkHref(link);
            if (!href) return;
            setBody((value) => `${value.trimEnd()}${value.trim() ? "\n\n" : ""}<${href}>`);
            setLink(null);
            form.current?.querySelector("textarea")?.focus();
          }}>{t("Add link")}</button>
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {aiReady && mode === "update" ? <button type="button" className={PILL} onClick={() => setAiOpen(!aiOpen)}
            aria-expanded={aiOpen}><MousePointer2 size={13} />{t("Write with Agent")}</button> : <span />}
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" aria-label={t("Add link")} title={t("Add link")} aria-expanded={link !== null} onClick={() => setLink(link === null ? "" : null)}
              className="rounded-full p-1.5 text-muted hover:bg-elevated hover:text-text"><Link2 size={14} /></button>
            <button type="button" disabled={busy} onClick={() => { setError(null); finish(); }} className="rounded-md px-2 text-small text-muted hover:text-text">{t("Cancel")}</button>
            <button type="submit" disabled={busy || !body.trim()} className={PILL}>{t(editing ? "Save changes" : mode === "comment" ? "Post comment" : "Post update")}</button>
          </div>
        </div>
      </form>
      {aiOpen && <AiEditPanel inline workspaceId={workspaceId} x={0} y={0}
        target={{mode:"document",text:updateBody,allowContinue:true,allowTasks:false,acceptLabel:t("Apply")}}
        onClose={() => setAiOpen(false)} onAccept={(text) => { setUpdateBody(text); setAiOpen(false); }} />}
    </div>}
    {error && <p role="alert" className="mt-1 text-small text-danger">{t(error)}</p>}
  </section>;
}
