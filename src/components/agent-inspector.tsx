"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Brain, CheckCircle2, FileText, LoaderCircle, MessageSquare, Search, Wrench, X } from "lucide-react";
import { listThreadTasksAction } from "@/app/agent-actions";
import { HarnessGlyph } from "@/components/agent-harness-glyph";
import { ProjectIcon, StatusIcon } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import { useMyAgentSettingsHref } from "@/components/my-agent-settings";
import { formatAgentStep } from "@/lib/agent-step-format";
import type { AgentStepFrame } from "@/lib/ai-client";
import type { AgentApproval, ThreadTask } from "@/lib/agent-threads";
import type { Status } from "@/lib/issues";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import type { MyAgentHeader, MyAgentThreadView } from "@/lib/org/my-agent";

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

type TouchedObject = {
  key: string;
  kind: "project" | "doc" | "task" | "board" | "search" | "tool";
  label: string;
  sub: string;
  href?: string;
  pageId?: string;
  issueId?: string;
};

const APPROVAL_SHORT: Record<AgentApproval, string> = {
  ask: "Ask each write",
  auto: "Auto-approve",
  full: "Full access",
};

/**
 * Toggleable right context inspector for the My Agent workspace.
 * Displays 100% real runtime state, touched workspace objects, generated tasks, and personal memories.
 */
export function AgentInspector({
  workspaceId,
  myAgent,
  engine,
  modelLabel,
  approval,
  temporary,
  busy,
  contextTokens,
  messageCount,
  threadId,
  project,
  activeView,
  steps,
  pages,
  memories,
  subscriptionSlot,
  onClose,
}: {
  workspaceId: string;
  myAgent: MyAgentHeader;
  engine: string;
  modelLabel: string;
  approval: AgentApproval;
  temporary: boolean;
  busy: boolean;
  contextTokens: number;
  messageCount: number;
  threadId: string | null;
  project: { id: string; name: string; color: string; icon?: string | null } | null;
  activeView: MyAgentThreadView | null;
  steps: AgentStepFrame[];
  pages: InspectorPageRef[];
  memories: InspectorMemoryItem[];
  subscriptionSlot?: ReactNode;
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

  const pageByTitle = useMemo(() => {
    const map = new Map<string, InspectorPageRef>();
    for (const p of pages) {
      if (p.title.trim()) map.set(p.title.trim().toLowerCase(), p);
    }
    return map;
  }, [pages]);

  const touched = useMemo<TouchedObject[]>(() => {
    const items: TouchedObject[] = [];
    const seen = new Set<string>();
    const push = (item: TouchedObject) => {
      if (seen.has(item.key)) return;
      seen.add(item.key);
      items.push(item);
    };

    if (project) {
      push({
        key: `project:${project.id}`,
        kind: "project",
        label: project.name,
        sub: t("Linked project"),
        href: `/${workspaceId}/projects/${project.id}`,
      });
    }

    if (activeView?.kind === "task" && activeView.identifier) {
      push({
        key: `focus-task:${activeView.identifier}`,
        kind: "task",
        label: `${activeView.identifier}${activeView.taskTitle ? ` ${activeView.taskTitle}` : ""}`,
        sub: t("Focus task"),
        href: `/${workspaceId}/issue/${activeView.identifier}`,
      });
    }

    for (const task of threadTasks) {
      push({
        key: `gen-task:${task.id}`,
        kind: "task",
        label: `${task.ref} ${task.title}`,
        sub: t("Generated"),
        issueId: task.id,
      });
    }

    for (const step of steps) {
      if (step.kind === "thinking") continue;
      const fmt = formatAgentStep(step, t);
      const target = fmt.target?.trim();
      if (!target) continue;

      if (fmt.iconKind === "read" || fmt.iconKind === "write") {
        const lower = target.toLowerCase();
        const exactPage =
          pageByTitle.get(lower) ??
          pages.find((p) => p.title.trim() && (lower.includes(p.title.trim().toLowerCase()) || p.title.trim().toLowerCase().includes(lower)));
        if (exactPage) {
          push({
            key: `page:${exactPage.id}`,
            kind: "doc",
            label: exactPage.title,
            sub: fmt.iconKind === "write" ? t("Edited doc") : t("Read doc"),
            pageId: exactPage.id,
          });
        } else if (/message board|留言板/i.test(fmt.action)) {
          push({
            key: `board:${target}`,
            kind: "board",
            label: target,
            sub: fmt.action,
          });
        } else if (/brief|简报|project|项目/i.test(fmt.action) && project && target === project.name) {
          // Already shown as linked project.
        } else {
          push({
            key: `obj:${fmt.iconKind}:${target}`,
            kind: fmt.iconKind === "read" ? "doc" : "tool",
            label: target,
            sub: fmt.action,
          });
        }
      } else if (fmt.iconKind === "search" && items.length < 10) {
        push({
          key: `search:${target}`,
          kind: "search",
          label: target,
          sub: t("Searched"),
        });
      }
    }

    return items.slice(0, 8);
  }, [project, workspaceId, activeView, threadTasks, steps, pages, pageByTitle, t]);

  const isApi = engine === "api";
  const hostText = isApi
    ? t("The server")
    : myAgent.device
      ? myAgent.online
        ? t("Your {device}", { device: t(myAgent.device) })
        : t("{place} · offline", { place: t("Your {device}", { device: t(myAgent.device) }) })
      : t("This computer");
  const hostOnline = isApi || myAgent.online;

  const visibleMemories = memories.slice(0, 5);

  return (
    <aside
      data-testid="agent-inspector"
      aria-label={t("Session overview & context")}
      className="flex h-full w-[272px] shrink-0 flex-col border-l border-border bg-bg"
    >
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border px-3.5">
        <span className="truncate text-small font-semibold text-text">{t("Session overview & context")}</span>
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

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-3.5">
        {/* Section 1: Real Runtime Environment */}
        <section>
          <div className="mb-2 flex items-center justify-between text-caption font-semibold text-faint">
            <span>{t("Runtime")}</span>
            {busy ? (
              <span className="inline-flex items-center gap-1 font-medium text-text">
                <LoaderCircle size={11} className="animate-spin" aria-hidden />
                {t("Running")}
              </span>
            ) : activeView?.kind === "task" && activeView.run?.review === "pending" ? (
              <span className="rounded bg-[#fdf1e0] px-1.5 py-0.5 text-caption font-medium text-[#955006]">
                {t("Waiting for your review")}
              </span>
            ) : null}
          </div>
          <div className="flex flex-col gap-2 rounded-[10px] border border-border bg-surface px-3 py-2.5 text-meta">
            <div className="flex items-center justify-between gap-2">
              <span className="text-faint">{t("Host")}</span>
              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-text">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${hostOnline ? "bg-[#22a06b]" : "bg-[#d0d0d0]"}`}
                  aria-hidden
                />
                <span className="truncate">{hostText}</span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-faint">{t("Engine")}</span>
              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-text">
                <HarnessGlyph engine={engine} size={12} className="text-muted" />
                <span className="truncate">{modelLabel || t(HARNESS_LABEL[engine] ?? engine)}</span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-faint">{t("Write approval")}</span>
              <span className="font-medium text-text">{t(APPROVAL_SHORT[approval])}</span>
            </div>
            {threadId && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-faint">{t("Context")}</span>
                <span className="font-medium tabular-nums text-text">
                  {contextTokens > 0
                    ? `~${contextTokens >= 1000 ? `${(contextTokens / 1000).toFixed(1)}k` : contextTokens} tok · ${t("{count} messages", { count: String(messageCount) })}`
                    : t("{count} messages", { count: String(messageCount) })}
                </span>
              </div>
            )}
            {subscriptionSlot && (
              <div className="flex items-center justify-between gap-2 border-t border-border-soft pt-2">
                <span className="text-faint">{t("Plan")}</span>
                <span className="min-w-0 truncate text-right">{subscriptionSlot}</span>
              </div>
            )}
          </div>
        </section>

        {/* Section 2: Real Touched Objects & Generated Tasks */}
        {threadId && (
          <section>
            <div className="mb-2 flex items-center justify-between text-caption font-semibold text-faint">
              <span>{t("Touched in this chat")}</span>
              <span className="tabular-nums">{touched.length}</span>
            </div>
            {touched.length === 0 ? (
              <p className="m-0 rounded-[9px] border border-border-soft bg-surface px-3 py-2.5 text-meta text-faint">
                {t("Projects, documents, and tasks referenced here will appear automatically.")}
              </p>
            ) : (
              <div className="flex flex-col gap-0.5">
                {touched.map((item) => {
                  const icon =
                    item.kind === "project" && project ? (
                      <ProjectIcon color={project.color} icon={project.icon} size={13} />
                    ) : item.kind === "doc" ? (
                      <FileText size={13} className="shrink-0 text-muted" />
                    ) : item.kind === "task" ? (
                      <CheckCircle2 size={13} className="shrink-0 text-muted" />
                    ) : item.kind === "board" ? (
                      <MessageSquare size={13} className="shrink-0 text-muted" />
                    ) : item.kind === "search" ? (
                      <Search size={13} className="shrink-0 text-muted" />
                    ) : (
                      <Wrench size={13} className="shrink-0 text-muted" />
                    );
                  const inner = (
                    <>
                      <span className="shrink-0">{icon}</span>
                      <span className="min-w-0 flex-1 truncate text-text">{item.label}</span>
                      <span className="ml-auto shrink-0 text-caption text-faint">{item.sub}</span>
                    </>
                  );
                  const cls =
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-meta transition-colors hover:bg-surface";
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
                  if (item.href) {
                    return (
                      <Link key={item.key} href={item.href} className={cls}>
                        {inner}
                      </Link>
                    );
                  }
                  return (
                    <div key={item.key} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-meta">
                      {inner}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Section 3: Real Generated Tasks if viewing task thread */}
        {activeView?.kind === "task" && threadTasks.length > 0 && (
          <section>
            <div className="mb-2 flex items-center justify-between text-caption font-semibold text-faint">
              <span>{t("Tasks generated")}</span>
              <span className="tabular-nums">{threadTasks.length}</span>
            </div>
            <div className="flex flex-col gap-0.5">
              {threadTasks.map((task) => (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => openIssue(task.id)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-meta transition-colors hover:bg-surface"
                >
                  <StatusIcon status={task.status as Status} size={12} />
                  <span className="min-w-0 flex-1 truncate text-text">{task.title}</span>
                  <span className="shrink-0 font-mono text-caption text-faint">{task.ref}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Section 4: Real Personal Memories */}
        <section>
          <div className="mb-2 flex items-center justify-between text-caption font-semibold text-faint">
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
            <div className="rounded-[9px] border border-dashed border-border-strong bg-surface px-3 py-2.5 text-meta leading-relaxed text-muted">
              {t("Temporary chats use no memory and keep none")}
            </div>
          ) : visibleMemories.length === 0 ? (
            <p className="m-0 rounded-[9px] border border-border-soft bg-surface px-3 py-2.5 text-meta leading-relaxed text-faint">
              {t("No memories saved yet. Ask My agent to remember preferences or facts for future chats.")}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {visibleMemories.map((memory) => (
                <div
                  key={memory.id}
                  className="rounded-[9px] border border-border-soft bg-surface px-2.5 py-2 text-meta leading-relaxed text-muted"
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
