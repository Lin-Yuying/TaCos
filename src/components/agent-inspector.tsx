"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ChevronRight, FileText, X } from "lucide-react";
import { listThreadTasksAction } from "@/app/agent-actions";
import { ProjectIcon, StatusIcon } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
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

export type OutputEntity = {
  key: string;
  kind: "doc" | "task";
  identifier?: string;
  title?: string;
  label: string;
  sub: string;
  href?: string;
  pageId?: string;
  issueId?: string;
  status?: Status;
};

const TASK_ID_RE = /^[A-Z][A-Z0-9]{1,11}-\d+$/;

export function extractThreadOutputs(input: {
  workspaceId: string;
  activeView: MyAgentThreadView | null;
  threadTasks: ThreadTask[];
  steps: AgentStepFrame[];
  pages: InspectorPageRef[];
  t: ReturnType<typeof useT>;
}): OutputEntity[] {
  const { workspaceId, activeView, threadTasks, steps, pages, t } = input;
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const pageByTitle = new Map<string, InspectorPageRef>();
  for (const p of pages) {
    if (p.title.trim()) pageByTitle.set(p.title.trim().toLowerCase(), p);
  }

  const items: OutputEntity[] = [];
  const seen = new Set<string>();
  const push = (item: OutputEntity) => {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    items.push(item);
  };

  if (activeView?.kind === "task" && activeView.identifier) {
    push({
      key: `task:${activeView.identifier}`,
      kind: "task",
      identifier: activeView.identifier,
      title: activeView.taskTitle || undefined,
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
      identifier: task.ref,
      title: task.title || undefined,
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
          const nested =
            args && typeof args.arguments === "object" && args.arguments
              ? (args.arguments as Record<string, unknown>)
              : args;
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

    if (
      toolName === "get_task" ||
      toolName === "get_issue" ||
      toolName === "add_comment" ||
      toolName === "claim_task"
    ) {
      const fmt = formatAgentStep(step, t);
      const target = fmt.target?.trim() ?? "";
      if (TASK_ID_RE.test(target)) {
        push({
          key: `task:${target}`,
          kind: "task",
          identifier: target,
          label: target,
          sub: fmt.action,
          href: `/${workspaceId}/issue/${target}`,
        });
      }
    }
  }

  return items.slice(0, 12);
}

/**
 * Contextual right Outputs drawer for active My Agent conversations (collapsed by default;
 * header toggle only surfaces when this thread actually has linked docs or tasks).
 * Shows only real documents and tasks touched or generated in this chat — zero runtime noise.
 */
export function AgentInspector({
  workspaceId,
  busy,
  threadId,
  project,
  activeView,
  steps,
  pages,
  prefetchedTasks,
  onClose,
}: {
  workspaceId: string;
  temporary?: boolean;
  busy: boolean;
  threadId: string | null;
  project: { id: string; name: string; color: string; icon?: string | null } | null;
  activeView: MyAgentThreadView | null;
  steps: AgentStepFrame[];
  pages: InspectorPageRef[];
  memories?: InspectorMemoryItem[];
  prefetchedTasks?: ThreadTask[];
  onClose: () => void;
}) {
  const t = useT();
  const { openIssue, openPage } = useUI();
  const [loadedTasks, setLoadedTasks] = useState<ThreadTask[]>([]);

  useEffect(() => {
    if (prefetchedTasks !== undefined || !threadId || busy) return;
    let cancelled = false;
    void listThreadTasksAction(workspaceId, threadId)
      .then((res) => {
        if (!cancelled && res.ok) setLoadedTasks(res.data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspaceId, threadId, busy, prefetchedTasks]);

  const threadTasks = prefetchedTasks ?? loadedTasks;
  const entities = useMemo(
    () => extractThreadOutputs({ workspaceId, activeView, threadTasks, steps, pages, t }),
    [workspaceId, activeView, threadTasks, steps, pages, t]
  );

  return (
    <aside
      data-testid="agent-inspector"
      aria-label={t("Conversation outputs")}
      className="flex h-full w-[264px] shrink-0 flex-col border-l border-border-soft bg-surface/50"
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-soft px-3.5">
        <span className="truncate text-body font-semibold text-text">{t("Conversation outputs")}</span>
        <button
          type="button"
          onClick={onClose}
          title={t("Hide outputs")}
          aria-label={t("Hide outputs")}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-muted transition-colors hover:bg-elevated hover:text-text"
        >
          <X size={13.5} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {project && (
          <Link
            href={`/${workspaceId}/projects/${project.id}`}
            className="group flex items-center gap-2 rounded-[10px] border border-border-soft bg-bg px-2.5 py-2 text-small text-text transition-colors hover:border-border-strong"
          >
            <ProjectIcon color={project.color} icon={project.icon} size={13} />
            <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
            <ChevronRight
              size={13}
              className="shrink-0 text-faint transition-transform group-hover:translate-x-0.5"
              aria-hidden
            />
          </Link>
        )}

        {entities.length === 0 ? (
          <p className="m-0 px-1 py-2 text-meta leading-relaxed text-faint">
            {t("No documents or tasks referenced yet.")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {entities.map((item) => {
              const icon =
                item.kind === "doc" ? (
                  <FileText size={13.5} className="shrink-0 text-muted" />
                ) : item.status ? (
                  <StatusIcon status={item.status} size={13} />
                ) : (
                  <CheckCircle2 size={13.5} className="shrink-0 text-muted" />
                );
              const content = (
                <>
                  <span className="flex items-center gap-1.5 text-small font-medium text-text">
                    {icon}
                    {item.identifier && (
                      <span className="shrink-0 font-mono text-meta font-normal tabular-nums text-faint">
                        {item.identifier}
                      </span>
                    )}
                    {(!item.identifier || item.title) && (
                      <span className="min-w-0 flex-1 truncate">{item.title ?? item.label}</span>
                    )}
                  </span>
                  <span className="block pl-5 text-meta text-faint">{item.sub}</span>
                </>
              );
              const cls =
                "block w-full space-y-0.5 rounded-[10px] border border-border-soft bg-bg p-2.5 text-left transition-colors hover:border-border-strong";
              if (item.pageId) {
                return (
                  <button key={item.key} type="button" onClick={() => openPage(item.pageId!)} className={cls}>
                    {content}
                  </button>
                );
              }
              if (item.issueId) {
                return (
                  <button key={item.key} type="button" onClick={() => openIssue(item.issueId!)} className={cls}>
                    {content}
                  </button>
                );
              }
              return (
                <Link key={item.key} href={item.href!} className={cls}>
                  {content}
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
