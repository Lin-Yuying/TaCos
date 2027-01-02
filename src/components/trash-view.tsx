"use client";

import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { TOAST_DISMISS, useUI } from "@/components/ui-context";
import { entityHref } from "@/lib/ui/entity-actions";
import { useRouter, useSearchParams } from "next/navigation";
import { FileText, Trash2, Undo2 } from "lucide-react";
import {
  purgeIssueAction,
  purgeProjectAction,
  restoreIssueAction,
  restoreProjectAction,
} from "@/app/actions";
import { purgePageAction, restorePageAction } from "@/app/pages-actions";
import { ProjectIcon, StatusIcon } from "@/components/icons";
import { issueRef } from "@/lib/format";
import type { TrashedIssue, TrashedProject } from "@/lib/issues";
import type { TrashedPage } from "@/lib/pages";
import { TRASH_DAYS, trashDaysLeft } from "@/lib/trash-days";
import { useLocale, useT } from "@/components/i18n-context";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHead } from "@/components/ui/page-head";
import { WorkspaceTrashList } from "@/components/workspace-trash-list";

const TABS = [["all", "All"], ["tasks", "Tasks"], ["docs", "Documents"], ["projects", "Projects"]] as const;
type Tab = (typeof TABS)[number][0];
// Restore and Delete forever are drawn as quiet text buttons with an icon (design-final p17/01).
const ROW_BTN = "inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text disabled:opacity-40 [&>svg]:size-3.5";

/** The Trash (design-final p17/01–04): what was deleted, grouped by kind, each with its days left. */
export function TrashView({
  workspaceId,
  userId,
  isOwner,
  isAdmin = false,
  projects,
  issues,
  docs,
  deletedWorkspaces,
}: {
  workspaceId: string;
  userId: string;
  // The workspace owner/admin may clear shared items in the bin, not only the ones they created.
  isOwner: boolean;
  isAdmin?: boolean;
  projects: TrashedProject[];
  issues: TrashedIssue[];
  docs: TrashedPage[];
  deletedWorkspaces: ComponentProps<typeof WorkspaceTrashList>["items"];
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const requested = useSearchParams().get("tab");
  const tab: Tab = TABS.some(([value]) => value === requested) ? (requested as Tab) : "all";

  const { confirm, toast } = useUI();
  const running = useRef(new Set<string>());
  const [busy, setBusy] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  async function perform(id: string, action: () => Promise<{ ok: boolean; error?: string }>, restored?: { name: string; href: string }) {
    if (running.current.has(id)) return;
    running.current.add(id); setBusy([...running.current]);
    setErrors((previous) => ({ ...previous, [id]: "" }));
    try {
      const result = await action();
      if (!result.ok) { setErrors((previous) => ({ ...previous, [id]: result.error ?? "Could not save. Retry." })); return; }
      if (restored) {
        window.dispatchEvent(new CustomEvent(TOAST_DISMISS, { detail: { tag: `issue-deleted:${id}` } }));
        toast(t("Restored “{name}”", { name: restored.name }), { label: t("Open"), run: () => router.push(restored.href) }, { icon: <Undo2 /> });
      }
      router.refresh();
    } catch { setErrors((previous) => ({ ...previous, [id]: "Could not save. Retry." })); }
    finally { running.current.delete(id); setBusy([...running.current]); }
  }
  const forever = (name: string, body: string) => confirm(t("Delete {name} forever?", { name }), { eyebrow: t("Delete permanently"), body, action: t("Delete forever") });
  async function purgeProject(project: TrashedProject) {
    const body = project.issueCount === 1
      ? t("The project and its 1 task are removed for everyone in this workspace. This cannot be undone.")
      : t("The project and its {count} tasks are removed for everyone in this workspace. This cannot be undone.", { count: project.issueCount });
    if (await forever(project.name, body)) await perform(project.id, () => purgeProjectAction(workspaceId, project.id));
  }
  async function purgeIssue(issue: TrashedIssue) {
    if (await forever(issueRef(issue), t("The task, its comments and its history are removed for everyone in this workspace. This cannot be undone."))) await perform(issue.id, () => purgeIssueAction(workspaceId, issue.id));
  }
  async function purgeDoc(doc: TrashedPage) {
    const body = doc.subpageCount > 0
      ? t("The document and its {count} subpages are removed for everyone who can see them. This cannot be undone.", { count: doc.subpageCount })
      : t("The document is removed for everyone who can see it. This cannot be undone.");
    if (await forever(doc.title, body)) await perform(doc.id, () => purgePageAction(workspaceId, doc.id));
  }

  // Soonest to go first, as drawn: what expires today leads its group.
  const byExpiry = <T extends { deletedAt: string }>(rows: T[]) => [...rows].sort((a, b) => a.deletedAt.localeCompare(b.deletedAt));
  const deleted = (iso: string) => t("deleted {date}", { date: new Date(iso).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" }) });
  const total = projects.length + issues.length + docs.length;
  const shown = (kind: Tab) => tab === "all" || tab === kind;
  const listed = { all: total, tasks: issues.length, docs: docs.length, projects: projects.length }[tab];

  const row = (key: string, icon: ReactNode, title: ReactNode, meta: ReactNode, deletedAt: string, restore: (() => void) | null, purge: (() => void) | null, label: string) => {
    const days = trashDaysLeft(deletedAt);
    return (
      <div key={key} className="mx-2 flex min-h-14 items-center gap-3 rounded-[9px] px-3 py-1.5 transition-colors hover:bg-surface" data-trash-row>
        <span className="flex w-5 shrink-0 justify-center text-muted [&>svg]:size-3.5">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2 text-body text-text">{title}</div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-small tabular-nums text-faint">{meta}</div>
        </div>
        <span className={`shrink-0 whitespace-nowrap pr-2 text-meta tabular-nums ${days === 0 ? "text-[#f2994a]" : "text-faint"}`}>
          {days === 0 ? t("Expires today") : days === 1 ? t("1 day left") : t("{n} days left", { n: days })}
        </span>
        {restore ? (
          <button type="button" disabled={busy.includes(key)} onClick={restore} aria-label={t("Restore {name}", { name: label })} className={ROW_BTN}><Undo2 />{t("Restore")}</button>
        ) : <span className="w-[84px] shrink-0" aria-hidden />}
        {purge ? (
          <button type="button" disabled={busy.includes(key)} onClick={purge} aria-label={t("Delete {name} forever", { name: label })} className={ROW_BTN}><Trash2 />{t("Delete forever")}</button>
        ) : <span className="w-[118px] shrink-0" aria-hidden />}
      </div>
    );
  };
  const section = (title: string, children: ReactNode) => (
    <section className="max-w-[1160px] pt-6">
      <h2 className="mb-1.5 flex items-baseline gap-2 px-5 text-small font-semibold text-muted">{title}</h2>
      {children}
    </section>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHead
        title={t("Trash")}
        actions={<span className="text-small tabular-nums text-faint">{t("Restorable for {n} days", { n: TRASH_DAYS })}</span>}
        tabs={TABS.map(([value, label]) => ({ label: t(label), href: value === "all" ? "?" : `?tab=${value}`, on: tab === value }))}
      />
      <div className="min-h-0 flex-1 overflow-y-auto pb-10">
        {Object.entries(errors).filter(([, message]) => message).map(([id, message]) => <p role="alert" key={id} className="px-5 pt-3 text-small text-danger">{t(message)}</p>)}
        {listed === 0 && (
          <EmptyState className="pt-[172px]" icon={<Trash2 size={18} />} title={t("Trash is empty.")}
            hint={<span className="block max-w-[420px] text-pretty text-body tabular-nums">{t("Deleted tasks, documents and projects stay here for {n} days.", { n: TRASH_DAYS })}</span>} />
        )}
        {issues.length > 0 && shown("tasks") && section(t("Tasks"), byExpiry(issues).map((issue) => row(
          issue.id,
          <StatusIcon status={issue.status} size={14} />,
          <><span className="shrink-0 text-meta tabular-nums text-faint">{issueRef(issue)}</span><span className="truncate">{issue.title}</span></>,
          <><ProjectIcon color={issue.projectColor} icon={issue.projectIcon} size={12} /><span className="truncate">{issue.projectName} · {deleted(issue.deletedAt)}</span></>,
          issue.deletedAt,
          () => void perform(issue.id, () => restoreIssueAction(workspaceId, issue.id), { name: issue.title, href: entityHref(workspaceId, { kind: "task", id: issue.id }) }),
          () => void purgeIssue(issue),
          issueRef(issue),
        )))}
        {docs.length > 0 && shown("docs") && section(t("Documents"), byExpiry(docs).map((doc) => row(
          doc.id,
          doc.icon ? <span className="text-body leading-none">{doc.icon}</span> : <FileText />,
          <span className="truncate" data-trashed-doc>{doc.title}</span>,
          <span className="truncate">{doc.subpageCount > 0 && <>{doc.subpageCount === 1 ? t("1 subpage") : t("{count} subpages", { count: doc.subpageCount })} · </>}{deleted(doc.deletedAt)}</span>,
          doc.deletedAt,
          doc.canRestore !== false ? () => void perform(doc.id, () => restorePageAction(workspaceId, doc.id), { name: doc.title, href: entityHref(workspaceId, { kind: "document", id: doc.id }) }) : null,
          doc.createdBy === userId || isOwner || isAdmin ? () => void purgeDoc(doc) : null,
          doc.title,
        )))}
        {projects.length > 0 && shown("projects") && section(t("Projects"), byExpiry(projects).map((project) => {
          const canManageProject = project.createdBy === userId || isOwner || isAdmin;
          return row(
            project.id,
            <ProjectIcon color={project.color} icon={project.icon} size={15} />,
            <span className="truncate">{project.name}</span>,
            <span className="truncate">{project.issueCount === 1 ? t("1 task") : t("{count} tasks", { count: project.issueCount })} · {deleted(project.deletedAt)}</span>,
            project.deletedAt,
            canManageProject ? () => void perform(project.id, () => restoreProjectAction(workspaceId, project.id), { name: project.name, href: `/${workspaceId}/projects/${project.id}` }) : null,
            canManageProject ? () => void purgeProject(project) : null,
            project.name,
          );
        }))}
        {tab === "all" && deletedWorkspaces.length > 0 && (
          <div className="px-5 pt-6">
            <WorkspaceTrashList items={deletedWorkspaces} />
          </div>
        )}
      </div>
    </div>
  );
}
