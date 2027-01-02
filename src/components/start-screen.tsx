"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Bot, Box, FileText, List, Plus } from "lucide-react";
import { BOX, LINE, LINE_SUB, NARROW_PAGE, SEC, SEC_TITLE } from "@/lib/page-chrome";
import { useUI } from "@/components/ui-context";
import { ProjectIcon } from "@/components/icons";
import type { Project } from "@/lib/issues";
import { useT } from "@/components/i18n-context";
import { resolveRecentWorkAction } from "@/app/recent-work-actions";
import { closedTabStorageKey, recentWorkHrefs, recentWorkStorageKey } from "@/lib/ui/recent-work";
import { useStoredJson } from "@/lib/use-stored-json";

const EMPTY_HISTORY: string[] = [];

function ActionRow({
  icon,
  title,
  hint,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className={`${LINE} w-full text-left text-text`}>
      <span className="flex w-4 shrink-0 items-center justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block">{title}</span>
        <span className={`block ${LINE_SUB}`}>{hint}</span>
      </span>
    </button>
  );
}

function JumpRow({
  href,
  icon,
  title,
  meta,
}: {
  href: string;
  icon: ReactNode;
  title: string;
  meta?: string;
}) {
  return (
    <Link href={href} className={`${LINE} text-text`}>
      <span className="flex w-4 shrink-0 items-center justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {meta ? <span className={`shrink-0 tabular-nums ${LINE_SUB}`} suppressHydrationWarning>{meta}</span> : null}
    </Link>
  );
}

export function StartScreen({
  workspaceId,
  projects,
}: {
  workspaceId: string;
  projects: Project[];
}) {
  const t = useT();
  const router = useRouter();
  const { setComposerOpen, setProjectComposerOpen, scope } = useUI();
  const [recent] = useStoredJson<string[]>(recentWorkStorageKey(scope), EMPTY_HISTORY);
  const [closedTabs] = useStoredJson<string[]>(closedTabStorageKey(scope), EMPTY_HISTORY);
  const pending = useMemo(() => recentWorkHrefs(workspaceId, [
    ...(Array.isArray(recent) ? recent : []),
    ...(Array.isArray(closedTabs) ? closedTabs : []),
  ]), [recent, closedTabs, workspaceId]);
  const [resolved, setResolved] = useState<{
    list: typeof pending; rows: Awaited<ReturnType<typeof resolveRecentWorkAction>>;
  } | null>(null);
  useEffect(() => {
    if (!pending.length) return;
    let canceled = false;
    void resolveRecentWorkAction(workspaceId, pending).then((rows) => {
      if (!canceled) setResolved({ list: pending, rows: rows.slice(0, 5) });
    }).catch(() => { /* The default Start actions are still available. */ });
    return () => { canceled = true; };
  }, [workspaceId, pending]);
  const recentRows = resolved?.list === pending ? resolved.rows : [];
  const recentProjects = projects.slice(0, 5);

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className={`${NARROW_PAGE} max-w-[640px]`}>
        <p className="text-body text-muted">
          {t("Nothing is open. Start something, or pick up where you left off.")}
        </p>

        {recentRows.length > 0 && (
          <section className={SEC}>
            <h2 className={SEC_TITLE}>{t("Continue working")}</h2>
            <div className={BOX}>
              {recentRows.map((row) => (
                <JumpRow key={row.href} href={row.href}
                  icon={row.kind === "task" ? <List size={14} /> : row.icon
                    ? <span className="text-small leading-none" aria-hidden>{row.icon}</span>
                    : <FileText size={14} />}
                  title={row.title} meta={row.caption ?? t("Document")} />
              ))}
            </div>
          </section>
        )}

        <div className={BOX}>
          <ActionRow
            icon={<Plus size={14} />}
            title={t("New task")}
            hint={t("Capture something to work on — press C anywhere")}
            onClick={() => setComposerOpen(true)}
          />
          <ActionRow
            icon={<Box size={14} />}
            title={t("New project")}
            hint={t("Group tasks under a shared goal")}
            onClick={() => setProjectComposerOpen(true)}
          />
          <ActionRow
            icon={<Bot size={14} />}
            title={t("Ask Agent")}
            hint={t("Plan, draft and edit with the workspace agent")}
            onClick={() => router.push(`/${workspaceId}/agent`)}
          />
          <ActionRow
            icon={<List size={14} />}
            title={t("All tasks")}
            hint={t("See everything across projects")}
            onClick={() => router.push(`/${workspaceId}`)}
          />
          <ActionRow
            icon={<FileText size={14} />}
            title={t("Documents")}
            hint={t("Open the document library")}
            onClick={() => router.push(`/${workspaceId}/docs`)}
          />
        </div>

        {recentProjects.length > 0 && (
          <section className={SEC}>
            <h2 className={SEC_TITLE}>{t("Projects")}</h2>
            <div className={BOX}>
              {recentProjects.map((project) => (
                <JumpRow
                  key={project.id}
                  href={`/${workspaceId}/projects/${project.id}`}
                  icon={<ProjectIcon color={project.color} icon={project.icon} size={14} />}
                  title={project.name}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
