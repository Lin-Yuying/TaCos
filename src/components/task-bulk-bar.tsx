"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, Circle, Ellipsis, Tag, Trash2, UserRound, X } from "lucide-react";
import { useUI } from "@/components/ui-context";
import { deleteIssueAction } from "@/app/actions";
import { Menu, MenuItem } from "@/components/menu";
import { useT } from "@/components/i18n-context";
import { readJson } from "@/lib/ui/request";
import { PRIORITY_NAMES, STATUS_META, STATUS_ORDER, type Priority, type Status } from "@/lib/constants";
import { bulkUpdateIssuesAction } from "@/app/actions";
import type { BulkTaskPatch, BulkTaskResult } from "@/lib/issues";

// design-final p02/06: the kit .tb buttons in a floating bar.
const triggerClass =
  "flex h-[30px] items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text [&>svg]:size-3.5";
const DIVIDER = <span aria-hidden className="mx-1 h-5 w-px bg-border" />;

/** One bar for the multi-select of the list, board and table. */
export function TaskBulkBar({
  workspaceId,
  selected,
  clear,
  onResults,
}: {
  workspaceId: string;
  selected: string[];
  clear: () => void;
  onResults: (results: BulkTaskResult[]) => void;
}) {
  const t = useT();
  const router = useRouter();
  const { confirm } = useUI();
  // design-final p02/06: centred under the list, not the window, so the sidebar doesn't push it.
  const anchor = useRef<HTMLSpanElement>(null);
  const [center, setCenter] = useState<number | null>(null);
  useLayoutEffect(() => {
    const parent = anchor.current?.parentElement?.parentElement;
    if (!parent) return;
    const measure = () => { const rect = parent.getBoundingClientRect(); setCenter(rect.left + rect.width / 2); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  type Option = { id: string; name: string };
  const [members, setMembers] = useState<Option[]>([]);
  const [labels, setLabels] = useState<Option[]>([]);
  const [projects, setProjects] = useState<Option[]>([]);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [due, setDue] = useState("");

  useEffect(() => {
    let live = true;
    for (const [kind, setter] of [
      ["members", setMembers],
      ["labels", setLabels],
      ["projects", setProjects],
    ] as const) {
      void readJson<{ id: string; displayName?: string; name?: string }[]>(
        `/api/internal/${workspaceId}/${kind}`,
        (data): data is { id: string; displayName?: string; name?: string }[] => Array.isArray(data)
      )
        .then((data) => {
          if (!live) return;
          setter(
            data.map((item) => ({ id: item.id, name: item.displayName ?? item.name ?? item.id }))
          );
        })
        .catch(() => {
          /* the bar still works for the fields that loaded */
        });
    }
    return () => {
      live = false;
    };
  }, [workspaceId]);

  /** Moves the selected tasks to Trash after asking; they can be restored from there. */
  async function trash() {
    if (busy || selected.length === 0) return;
    if (!await confirm(t("Move {count} tasks to Trash?", { count: selected.length }), { body: t("You can restore them from Trash."), action: t("Move to Trash") })) return;
    setBusy(true);
    setError(null);
    try {
      const results: BulkTaskResult[] = [];
      for (const id of selected) {
        const result = await deleteIssueAction(workspaceId, id);
        results.push(result.ok ? { id, ok: true } : { id, ok: false, error: result.error });
      }
      const failed = results.filter((row) => !row.ok);
      setSummary(failed.length ? t("Updated {updated} tasks. {failed} failed: {reason}", { updated: results.length - failed.length, failed: failed.length, reason: t(failed[0].error ?? "") }) : null);
      onResults(results);
      router.refresh();
    } catch {
      setError(t("Could not save. Retry."));
    } finally {
      setBusy(false);
    }
  }

  async function apply(patch: BulkTaskPatch) {
    if (busy || selected.length === 0) return;
    setBusy(true);
    setError(null);
    setSummary(null);
    try {
      const result = await bulkUpdateIssuesAction(workspaceId, selected, patch);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const failed = result.data.results.filter((row) => !row.ok);
      setSummary(
        failed.length === 0
          ? t("Updated {count} tasks.", { count: result.data.updated })
          : t("Updated {updated} tasks. {failed} failed: {reason}", {
              updated: result.data.updated,
              failed: failed.length,
              reason: failed
                .slice(0, 3)
                .map((row) => row.error)
                .filter(Boolean)
                .join("; "),
            })
      );
      onResults(result.data.results);
      router.refresh();
    } catch {
      setError(t("Could not save. Retry."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-task-bulk role="toolbar" aria-label={t("Select tasks")} style={center !== null ? { left: center } : undefined} className="fixed bottom-6 left-1/2 max-[600px]:bottom-[72px] max-[600px]:w-[calc(100vw-32px)] z-40 flex min-h-11 w-max max-w-[calc(100vw-32px)] -translate-x-1/2 flex-wrap items-center gap-1 rounded-xl border border-border bg-bg py-1 pr-1.5 pl-3.5 text-body shadow-[0_8px_24px_rgba(0,0,0,.08)]">
      <span ref={anchor} hidden />
      <span className="font-medium text-text">
        {selected.length > 0 ? t("{count} selected", { count: selected.length }) : t("Select tasks to change them")}
      </span>
      {selected.length > 0 && <>
      {DIVIDER}
      <Menu width={180} triggerClassName={triggerClass} trigger={<><Circle />{t("Status")}</>}>
        {(close) => (
          <>
            {STATUS_ORDER.map((status) => (
              <MenuItem
                key={status}
                onSelect={() => {
                  close();
                  void apply({ status: status as Status });
                }}
              >
                {t(STATUS_META[status].label)}
              </MenuItem>
            ))}
          </>
        )}
      </Menu>
      <Menu width={220} triggerClassName={triggerClass} trigger={<><UserRound />{t("Assign to person, agent or squad")}</>}>
        {(close) => (
          <>
            <MenuItem
              onSelect={() => {
                close();
                void apply({ assigneeIds: [] });
              }}
            >
              <span className="text-faint">—</span> {t("Unassigned")}
            </MenuItem>
            {members.map((member) => (
              <MenuItem
                key={member.id}
                onSelect={() => {
                  close();
                  void apply({ assigneeIds: [member.id] });
                }}
              >
                {member.name}
              </MenuItem>
            ))}
          </>
        )}
      </Menu>
      <Menu width={200} triggerClassName={triggerClass} trigger={<><Tag />{t("Labels")}</>}>
        {(close) => (
          <>
            {labels.length === 0 ? (
              <div className="px-2 py-1 text-small text-faint">{t("No labels yet.")}</div>
            ) : (
              labels.map((label) => (
                <MenuItem
                  key={label.id}
                  onSelect={() => {
                    close();
                    void apply({ labelAdd: [label.name] });
                  }}
                >
                  {label.name}
                </MenuItem>
              ))
            )}
          </>
        )}
      </Menu>
      <button type="button" aria-label={t("Move to Trash")} title={t("Move to Trash")} disabled={busy} onClick={() => void trash()} className={triggerClass}><Trash2 /></button>
      <Menu width={200} triggerClassName={triggerClass} ariaLabel={t("More bulk changes")} trigger={<Ellipsis />}>
        {(close) => (
          <>
            <div className="px-2 pt-1 pb-0.5 text-caption text-faint">{t("Priority")}</div>
            {([4, 3, 2, 1, 0] as Priority[]).map((priority) => (
              <MenuItem key={priority} onSelect={() => { close(); void apply({ priority }); }}>{t(PRIORITY_NAMES[priority])}</MenuItem>
            ))}
            <div className="my-1 border-t border-border" />
            <div className="px-2 pt-1 pb-0.5 text-caption text-faint">{t("Project")}</div>
            {projects.map((project) => (
              <MenuItem key={project.id} onSelect={() => { close(); void apply({ projectId: project.id }); }}>{project.name}</MenuItem>
            ))}
            {labels.length > 0 && <>
              <div className="my-1 border-t border-border" />
              <div className="px-2 pt-1 pb-0.5 text-caption text-faint">{t("Remove label")}</div>
              {labels.map((label) => (
                <MenuItem key={label.id} onSelect={() => { close(); void apply({ labelRemove: [label.name] }); }}>{label.name}</MenuItem>
              ))}
            </>}
            <div className="my-1 border-t border-border" />
            <div className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-caption text-faint"><CalendarDays size={12} aria-hidden />{t("Due date")}</div>
            <div className="space-y-1.5 p-1">
              <input type="date" data-bulk-due aria-label={t("Due date")} value={due} onChange={(event) => setDue(event.target.value)}
                className="h-[30px] w-full rounded-lg border border-border-strong bg-bg px-2.5 text-body text-text" />
              <div className="flex items-center gap-2">
                <button type="button" disabled={!due || busy} onClick={() => { close(); void apply({ dueDate: due }); }}
                  className="inline-flex h-[30px] items-center rounded-lg border border-border bg-bg px-2.5 text-small text-text hover:bg-active disabled:opacity-40">{t("Apply")}</button>
                <button type="button" disabled={busy} onClick={() => { close(); void apply({ dueDate: null }); }} className="text-small text-muted hover:text-text">{t("Clear due date")}</button>
              </div>
            </div>
          </>
        )}
      </Menu>
      </>}
      {DIVIDER}
      <button type="button" aria-label={t("Clear")} title={t("Clear")} onClick={clear} disabled={busy} className={`${triggerClass} w-[30px] justify-center px-0 disabled:opacity-40`}>
        <X />
      </button>
      {summary ? (
        <span role="status" className="text-small text-muted">
          {summary}
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-small text-danger">
          {t(error)}
        </span>
      ) : null}
    </div>
  );
}
