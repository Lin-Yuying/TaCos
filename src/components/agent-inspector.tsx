"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Brain, CheckCircle2, ChevronRight, FileText, X } from "lucide-react";
import { listThreadTasksAction } from "@/app/agent-actions";
import { ProjectIcon, StatusIcon } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import { useMyAgentSettingsHref } from "@/components/my-agent-settings";
import { formatAgentStep } from "@/lib/agent-step-format";
import type { AgentStepFrame } from "@/lib/ai-client";
import type { ThreadTask } from "@/lib/agent-threads";
import type { Status } from "@/lib/issues";
import type { MyAgentThreadView } from "@/lib/org/my-agent";

export type InspectorMemoryItem = {
  id: string;
  kind: "preference" | "fact" | "commitment";
  body: string;
  status: string | null;
  dueAt: string | null;
};

export type InspectorPageRef = {
  id: string;
  title: string;
  projectId: string | null;
};

type ContextEntity = {
  key: string;
  kind: "doc" | "task";
  label: string;
  sub: string;
  href?: string;
  pageId?: string;
  issueId?: string;
  status?: Status;
};

const TASK_ID_RE = /^[A-Z][A-Z0-9]{1,11}-\d+$/;

/**
 * Toggleable right context panel for My Agent (collapsed by default).
 * Shows only real, actionable workspace entities bound to or touched by this chat
 * (linked project, documents, tasks) and personal memories — zero redundant runtime noise
 * and zero search-keyword fragments.
 */
export function AgentInspector({
  workspaceId,
  temporary,
  busy,
  threadId,
  project,
  activeView,
  steps,
  pages,
  memories,
  onClose,
}: {
  workspaceId: string;
  temporary: boolean;
  busy: boolean;
  threadId: string | null;
  project: { id: string; name: string; color: string; icon?: string | null } | null;
  activeView: MyAgentThreadView | null;
  steps: AgentStepFrame[];
  pages: InspectorPageRef[];
  memories: InspectorMemoryItem[];
  onClose: () => void;
}) {
  const t = useT();
  const { openIssue, openPage } = useUI();
  const settingsHref = useMyAgentSettingsHref();
  const [threadTasks, setThreadTasks] = useState<ThreadTask[]>([]);

  useEffect(() => {
    if (!threadId || busy) return;
    let cancelled = false;
    void listThreadTasksAction(workspaceId, threadId)
      .then((res) => {
        if (!cancelled && res.ok) setThreadTasks(res.data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspaceId, threadId, busy]);

  const pageById = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);
  const pageByTitle = useMemo(() => {
    const map = new Map<string, InspectorPageRef>();
    for (const p of pages) {
      if (p.title.trim()) map.set(p.title.trim().toLowerCase(), p);
    }
    return map;
  }, [pages]);

  const entities = useMemo<ContextEntity[]>(() => {
    const items: ContextEntity[] = [];
    const seen = new Set<string>();
    const push = (item: ContextEntity) => {
      if (seen.has(item.key)) return;
      seen.add(item.key);
      items.push(item);
    };

    if (activeView?.kind === "task" && activeView.identifier) {
      push({
        key: `task:${activeView.identifier}`,
        kind: "task",
        label: `${activeView.identifier}${activeView.taskTitle ? ` ${activeView.taskTitle}` : ""}`,
        sub: t("Focus task"),
        href: `/${workspaceId}/issue/${activeView.identifier}`,
        status: activeView.taskStatus as Status | undefined,
      });
    }

    for (const task of threadTasks) {
      push({
        key: `task:${task.ref}`,
        kind: "task",
        label: `${task.ref} ${task.title}`,
        sub: t("Generated"),
        issueId: task.id,
        status: task.status as Status | undefined,
      });
    }

    for (const step of steps) {
      if (step.kind !== "tool") continue;
      const dot = step.title.indexOf(".");
      const toolName = dot > 0 ? step.title.slice(dot + 1) : step.title;

      // Real documents opened or edited in this chat
      if (
        toolName === "get_doc" ||
        toolName === "get_page" ||
        toolName === "edit_doc" ||
        toolName === "update_page" ||
        toolName === "create_doc" ||
        toolName === "create_page"
      ) {
        const fmt = formatAgentStep(step, t);
        let matchedPage: InspectorPageRef | undefined;
        if (step.detail) {
          try {
            const parsed = JSON.parse(step.detail) as { arguments?: Record<string, unknown> };
            const args = parsed.arguments;
            const nested = args && typeof args.arguments === "object" && args.arguments ? (args.arguments as Record<string, unknown>) : args;
            const rawId = typeof nested?.id === "string" ? nested.id.trim() : "";
            const rawTitle = typeof nested?.title === "string" ? nested.title.trim() : "";
            if (rawId) matchedPage = pageById.get(rawId);
            if (!matchedPage && rawTitle) matchedPage = pageByTitle.get(rawTitle.toLowerCase());
          } catch {
            /* fallback to formatted target */
          }
        }
        if (!matchedPage && fmt.target) {
          matchedPage = pageByTitle.get(fmt.target.trim().toLowerCase());
        }
        if (matchedPage) {
          push({
            key: `page:${matchedPage.id}`,
            kind: "doc",
            label: matchedPage.title,
            sub: fmt.iconKind === "write" ? t("Edited doc") : t("Read doc"),
            pageId: matchedPage.id,
          });
        }
        continue;
      }

      // Real task identifiers referenced by task tools
      if (toolName === "get_task" || toolName === "get_issue" || toolName === "add_comment" || toolName === "claim_task") {
        const fmt = formatAgentStep(step, t);
        const target = fmt.target?.trim() ?? "";
        if (TASK_ID_RE.test(target)) {
          push({
            key: `task:${target}`,
            kind: "task",
            label: target,
            sub: fmt.action,
            href: `/${workspaceId}/issue/${target}`,
          });
        }
      }
    }

    return items.slice(0, 10);
  }, [workspaceId, activeView, threadTasks, steps, pageById, pageByTitle, t]);

  const visibleMemories = memories.slice(0, 6);

  return (
    <aside
      data-testid="agent-inspector"
      aria-label={t("Conversation context")}
      className="flex h-full w-[264px] shrink-0 flex-col border-l border-border-soft bg-surface/40"
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-soft px-3.5">
        <span className="truncate text-small font-semibold text-text">{t("Conversation context")}</span>
        <button
          type="button"
          onClick={onClose}
          title={t("Hide context panel")}
          aria-label={t("Hide context panel")}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3.5 py-3.5">
        {/* Section 1: Linked Project (only when a project is linked) */}
        {project && (
          <section>
            <div className="mb-1.5 text-caption font-medium text-faint">{t("Linked project")}</div>
            <Link
              href={`/${workspaceId}/projects/${project.id}`}
              className="group flex items-center gap-2 rounded-[9px] border border-border-soft bg-bg px-2.5 py-2 text-small text-text transition-colors hover:border-border"
            >
              <ProjectIcon color={project.color} icon={project.icon} size={14} />
              <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
              <ChevronRight size={13} className="shrink-0 text-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </section>
        )}

        {/* Section 2: Real Referenced Documents & Tasks */}
        {threadId && (
          <section>
            <div className="mb-1.5 flex items-center justify-between text-caption font-medium text-faint">
              <span>{t("Documents & tasks")}</span>
              {entities.length > 0 && <span className="tabular-nums">{entities.length}</span>}
            </div>
            {entities.length === 0 ? (
              <p className="m-0 px-0.5 text-meta leading-relaxed text-faint">
                {t("No documents or tasks referenced yet.")}
              </p>
            ) : (
              <div className="flex flex-col gap-0.5">
                {entities.map((item) => {
                  const icon =
                    item.kind === "doc" ? (
                      <FileText size={13} className="shrink-0 text-muted" />
                    ) : item.status ? (
                      <StatusIcon status={item.status} size={12} />
                    ) : (
                      <CheckCircle2 size={13} className="shrink-0 text-muted" />
                    );
                  const inner = (
                    <>
                      <span className="shrink-0">{icon}</span>
                      <span className="min-w-0 flex-1 truncate text-text">{item.label}</span>
                      <span className="ml-auto shrink-0 text-caption text-faint">{item.sub}</span>
                    </>
                  );
                  const cls =
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-meta transition-colors hover:bg-active";
                  if (item.pageId) {
                    return (
                      <button key={item.key} type="button" onClick={() => openPage(item.pageId!)} className={cls}>
                        {inner}
                      </button>
                    );
                  }
                  if (item.issueId) {
                    return (
                      <button key={item.key} type="button" onClick={() => openIssue(item.issueId!)} className={cls}>
                        {inner}
                      </button>
                    );
                  }
                  return (
                    <Link key={item.key} href={item.href!} className={cls}>
                      {inner}
                    </Link>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Section 3: Personal Memories */}
        <section>
          <div className="mb-1.5 flex items-center justify-between text-caption font-medium text-faint">
            <span className="inline-flex items-center gap-1">
              <Brain size={11} aria-hidden />
              {t("Personal memory")}
            </span>
            <Link
              href={settingsHref(workspaceId, "memory")}
              scroll={false}
              className="font-normal text-faint transition-colors hover:text-text"
            >
              {memories.length > 0 ? t("{count} · Manage", { count: String(memories.length) }) : t("Manage")}
            </Link>
          </div>
          {temporary ? (
            <p className="m-0 rounded-[9px] border border-dashed border-border-strong bg-bg px-2.5 py-2 text-meta leading-relaxed text-muted">
              {t("Temporary chats use no memory and keep none")}
            </p>
          ) : visibleMemories.length === 0 ? (
            <p className="m-0 px-0.5 text-meta leading-relaxed text-faint">
              {t("No personal memories yet.")}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {visibleMemories.map((memory) => (
                <div
                  key={memory.id}
                  className="rounded-[9px] border border-border-soft bg-bg px-2.5 py-2 text-meta leading-relaxed text-muted"
                >
                  {memory.body}
                </div>
              ))}
              {memories.length > visibleMemories.length && (
                <Link
                  href={settingsHref(workspaceId, "memory")}
                  scroll={false}
                  className="px-1 text-caption text-faint hover:text-text"
                >
                  {t("View all {count} memories", { count: String(memories.length) })}
                </Link>
              )}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
