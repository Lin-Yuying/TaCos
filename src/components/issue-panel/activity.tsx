"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Info, LoaderCircle } from "lucide-react";
import { AgentFace } from "@/components/team-view";
import { useT } from "@/components/i18n-context";
import type { Comment } from "@/lib/issues";
import type { TaskRun } from "@/lib/org/task-runs";
import { normalizeUsername, parseMentions } from "@/lib/mentions";
import type { TimelineEntry } from "./comments";

const RUNNING = "#f2c94c";
const LIVE = new Set(["queued", "running"]);

function minutes(from: string, to: string | null, t: ReturnType<typeof useT>): string {
  const value = Math.max(1, Math.round(((to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime()) / 60_000));
  const label = value < 60 ? t("{n} min", { n: value }) : t("{n} h", { n: Math.round(value / 60) });
  return label.replace(/ (?=\S+$)/, "\u00A0");
}

/** One line of Activity that is not a comment: a 28px face, then the sentence (`.ev` + `.evline`). */
function Line({ face, children, at }: { face: ReactNode; children: ReactNode; at?: string }) {
  return (
    <div className="grid grid-cols-[28px_1fr] gap-x-3" data-activity-line>
      {face}
      <div className="min-w-0 pt-[4px] text-small text-muted [&_b]:font-medium [&_b]:text-text">
        {children}{at && <span className="ml-2 text-meta tabular-nums text-faint">{at}</span>}
      </div>
    </div>
  );
}

/** The run a comment started: the first run of an agent it mentions, from the comment on. */
export function runFromComment(comment: Comment, runs: TaskRun[]): TaskRun | null {
  if (!comment.author) return null;
  const names = new Set(parseMentions(comment.body));
  return runs.find((run) => run.requesterId === comment.author!.id && run.createdAt >= comment.createdAt
    && !run.personal && run.agentId
    && (names.has(normalizeUsername(run.agentName)) || names.has(`agent.${run.agentId}`.toLowerCase()))) ?? null;
}

/**
 * Activity besides comments (design-final p02/01, p02/03): what each run is doing,
 * and the card under a comment that started a run.
 */
export function useActivity({ runs, comments, workspaceId, currentUserId, assigneeNames }: {
  runs: TaskRun[];
  comments: Comment[];
  workspaceId: string;
  currentUserId: string;
  assigneeNames: string[];
}) {
  const t = useT();
  const fromComment = new Map<string, TaskRun>();
  for (const comment of comments) {
    const run = runFromComment(comment, runs);
    if (run) fromComment.set(comment.id, run);
  }
  const shown = new Set([...fromComment.values()].map((run) => run.id));

  const timeline: TimelineEntry[] = [];
  for (const run of runs) {
    if (!LIVE.has(run.status) || shown.has(run.id)) continue;
    timeline.push({
      key: `run-${run.id}`,
      // What is going on now comes after what happened (design-final p02/01).
      at: `9998-${run.createdAt}`,
      node: <Line face={<AgentFace size={28} />} at={minutes(run.createdAt, null, t)}>
        <LoaderCircle size={14} aria-hidden className="mr-1 inline-block align-[-2px]" style={{ color: RUNNING }} />
        <b>{run.agentName}</b> {t(run.status === "queued" ? "is waiting to run" : "is running")}
      </Line>,
    });
  }

  function afterComment(comment: Comment): ReactNode {
    const run = fromComment.get(comment.id);
    if (!run) return null;
    const live = LIVE.has(run.status);
    const href = `/${workspaceId}/team/agents/${run.agentId}`;
    const assignees = assigneeNames.length ? assigneeNames.join(", ") : null;
    const reviewers = [run.requesterId === currentUserId ? t("you") : run.requesterName, run.managerId === currentUserId ? null : run.managerName].filter(Boolean);
    const state = live
      ? t(run.status === "queued" ? "{agent} will run from your comment" : "{agent} started a run from your comment", { agent: "\u0000" })
      : run.status === "failed" ? t("{agent} could not finish the run from your comment", { agent: "\u0000" })
      : run.status === "cancelled" ? t("{agent}’s run from your comment was stopped", { agent: "\u0000" })
      : t("{agent} finished the run from your comment", { agent: "\u0000" });
    const [before, after] = state.split("\u0000");
    return <>
      <div className="mt-1.5 ml-10 flex items-center gap-2 rounded-[10px] border border-border px-2.5 py-2 text-small text-muted" data-comment-run={run.status}>
        {live && <LoaderCircle size={14} aria-hidden className="shrink-0 animate-spin" style={{ color: RUNNING }} />}
        <span className="min-w-0 truncate">{before}<b className="font-medium text-text">{run.agentName}</b>{after} · <span className="whitespace-nowrap tabular-nums">{minutes(run.createdAt, run.finishedAt, t)}</span></span>
        <span className="flex-1" />
        <Link href={href} className="inline-flex h-6 shrink-0 items-center rounded-[7px] px-2 text-small text-muted hover:bg-elevated hover:text-text">{t("Open run")}</Link>
      </div>
      {live && <p className="mt-1.5 ml-10 flex items-start gap-1.5 text-small text-faint" data-comment-run-note>
        <Info size={13} aria-hidden className="mt-[3px] shrink-0" />
        <span>
          {assignees ? t("{assignees} stays the assignee.", { assignees }) + " " : ""}
          {t("{agent}’s result comes back here as a comment;", { agent: run.agentName })}{" "}
          {reviewers.length > 1
            ? t("{requester} or {manager}, {agent}’s manager, reviews it.", { requester: reviewers[0]!, manager: reviewers[1]!, agent: run.agentName })
            : t("{requester} reviews it.", { requester: reviewers[0] ?? t("you") })}
        </span>
      </p>}
    </>;
  }

  return { timeline, afterComment };
}
