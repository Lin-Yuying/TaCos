import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { artifacts, projectResources, projects } from "@/db/schema";
import { PRIORITY_META, STATUS_META } from "@/lib/constants";
import { getOverviewAccess, getProject, listIssues, type IssueWithLabels } from "@/lib/issues";
import { listActiveMcpAgents } from "@/lib/mcp-presence";
import { listPages } from "@/lib/pages";
import { listProjectMilestones } from "@/lib/planning/milestones";
import { listProjectNotes } from "@/lib/org/project-notes";
import { listBoardMessages } from "@/lib/project-board";
import { PROJECT_HEALTH, PROJECT_PHASES, PROJECT_URGENCIES, type ProjectUpdate } from "@/lib/project-overview-details";
import {
  countProjectOverviewUpdates,
  listProjectOverviewUpdatesUnfiltered,
  readProjectOverviewDetails,
} from "@/lib/project-overview-store";
import { isProjectPaused, readRawProjectProperties } from "@/lib/project-pause-guard";
import { taskRunLine } from "@/lib/task-run-line";

const MAX_OVERVIEW_CHARS = 2_400;
const MAX_LATEST_UPDATE_CHARS = 2_400;
const MAX_BRIEF_TASKS = 45;
const MAX_RECENT_BOARD = 8;

export type ProjectBriefData = {
  projectId: string;
  projectKey: string;
  projectName: string;
  paused: boolean;
  text: string;
  counts: { todo: number; in_progress: number; done: number; canceled: number; open: number };
  pinnedCount: number;
  activeAgentCount: number;
};

/**
 * Compact panoramic project situational brief shared by:
 * - internal Runner / API `agentContext` (src/lib/ai.ts)
 * - internal agent tool `get_project_brief` (src/lib/agent-tools.ts)
 * - external MCP tool `get_project_brief` & Resource `tacos://projects/{key}/brief`
 */
export async function buildProjectBrief(input: {
  workspaceId: string;
  projectId: string;
  viewerId?: string | null;
  /** When false (shared agents / peer-agent chats), exclude private (shared = 0) documents. */
  allowPrivateDocs?: boolean;
  /** Optional dynamic caps used by slot-budgeted agentContext(). */
  maxOverviewChars?: number;
  maxUpdateChars?: number;
  maxTasks?: number;
}): Promise<ProjectBriefData | null> {
  const db = getDb();
  const project = input.viewerId
    ? await getProject(input.workspaceId, input.projectId, input.viewerId)
    : db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.id, input.projectId),
            eq(projects.workspaceId, input.workspaceId),
            isNull(projects.deletedAt)
          )
        )
        .get();
  if (!project) return null;

  const projectRow = db
    .select({ doc: projects.doc })
    .from(projects)
    .where(eq(projects.id, project.id))
    .get();
  const rawProps = readRawProjectProperties(project.id);
  const paused = isProjectPaused(input.workspaceId, project.id);
  const canViewOverview = input.viewerId
    ? (await getOverviewAccess(input.workspaceId, project.id, input.viewerId)).canView
    : true;

  const [issues, board, pages, overviewDetails, milestones] = await Promise.all([
    listIssues(input.workspaceId, {
      projectId: project.id,
      ...(input.viewerId ? { viewerId: input.viewerId } : {}),
    }),
    listBoardMessages(input.workspaceId, project.id, input.viewerId ?? null),
    input.viewerId ? listPages(input.workspaceId, input.viewerId) : Promise.resolve([]),
    canViewOverview && input.viewerId
      ? readProjectOverviewDetails(input.workspaceId, project.id, input.viewerId)
      : Promise.resolve(null),
    listProjectMilestones(input.workspaceId, project.id),
  ]);

  const latestUpdate: ProjectUpdate | null = canViewOverview
    ? (overviewDetails?.latest ?? (input.viewerId ? null : listProjectOverviewUpdatesUnfiltered(project.id, 1)[0] ?? null))
    : null;
  const updateCount = canViewOverview ? countProjectOverviewUpdates(project.id) : 0;
  const overviewCommentsCount = canViewOverview
    ? Number(
        (
          db.$client
            .prepare("SELECT count(*) AS n FROM overview_comments WHERE project_id = ?")
            .get(project.id) as { n?: number } | undefined
        )?.n ?? 0
      )
    : 0;
  const maxOverviewChars = Math.max(400, input.maxOverviewChars ?? MAX_OVERVIEW_CHARS);
  const maxUpdateChars = Math.max(400, input.maxUpdateChars ?? MAX_LATEST_UPDATE_CHARS);
  const maxBriefTasks = Math.max(5, input.maxTasks ?? MAX_BRIEF_TASKS);

  const includePrivate = input.allowPrivateDocs !== false;
  const projectPages = pages.filter(
    (p) => p.agentReadable && p.projectId === project.id && (p.shared || (includePrivate && p.createdBy === input.viewerId))
  );
  const resourceLinks = canViewOverview
    ? db
        .select({
          title: projectResources.title,
          url: projectResources.url,
        })
        .from(projectResources)
        .where(and(eq(projectResources.projectId, project.id), eq(projectResources.kind, "link")))
        .all()
    : [];
  const projectArtifacts = canViewOverview
    ? db
        .select({
          id: artifacts.id,
          name: artifacts.name,
          sizeBytes: artifacts.sizeBytes,
          agentLabel: artifacts.agentLabel,
          createdAt: artifacts.createdAt,
        })
        .from(artifacts)
        .where(and(eq(artifacts.workspaceId, input.workspaceId), eq(artifacts.projectId, project.id)))
        .all()
    : [];

  const runningRows = db.$client
    .prepare(
      `SELECT r.id, r.issue_id AS issueId, r.agent_id AS agentId, a.name AS agentName, a.personal, u.display_name AS ownerName
       FROM agent_runs r
       LEFT JOIN workspace_agents a ON a.id = r.agent_id
       LEFT JOIN users u ON u.id = coalesce(a.created_by, r.user_id)
       WHERE r.workspace_id = ? AND r.status = 'running'
         AND (
           json_extract(CASE WHEN json_valid(r.payload) THEN r.payload ELSE '{}' END, '$.projectId') = ?
           OR r.issue_id IN (SELECT id FROM issues WHERE project_id = ?)
         )`
    )
    .all(input.workspaceId, project.id, project.id) as {
    id: string;
    issueId: string | null;
    agentId: string | null;
    agentName: string | null;
    personal: number | null;
    ownerName: string | null;
  }[];

  const mcpAgents = listActiveMcpAgents(input.workspaceId, project.id);
  const issueById = new Map<string, IssueWithLabels>(issues.map((i) => [i.id, i]));

  const todo = issues.filter((i) => i.status === "todo").length;
  const inProgress = issues.filter((i) => i.status === "in_progress").length;
  const done = issues.filter((i) => i.status === "done").length;
  const canceled = issues.filter((i) => i.status === "canceled").length;
  const open = issues.filter((i) => i.status !== "done" && i.status !== "canceled");

  const lines: string[] = [];
  lines.push(`# Project Brief: ${project.name} (${project.key})`);
  if (paused) {
    lines.push("!! PROJECT STATUS: PAUSED — All agent write tools are frozen until a human resumes this project. Do not attempt writes.");
  }
  const metaParts: string[] = [];
  if (canViewOverview) {
    const statusVal = overviewDetails?.properties.status ?? (rawProps.status as keyof typeof PROJECT_PHASES | null);
    const priorityVal = overviewDetails?.properties.priority ?? (rawProps.priority as keyof typeof PROJECT_URGENCIES | null);
    const targetDateVal = overviewDetails?.properties.targetDate ?? rawProps.targetDate;
    if (statusVal && statusVal in PROJECT_PHASES) metaParts.push(`Status: ${PROJECT_PHASES[statusVal]}`);
    else if (typeof rawProps.status === "string" && rawProps.status) metaParts.push(`Status: ${rawProps.status}`);
    if (priorityVal && priorityVal in PROJECT_URGENCIES) metaParts.push(`Priority: ${PROJECT_URGENCIES[priorityVal]}`);
    if (targetDateVal) metaParts.push(`Target date: ${targetDateVal}`);
  }
  const projectNotes = listProjectNotes(input.workspaceId, project.id, 12);
  const doc = canViewOverview ? (projectRow?.doc ?? "").trim() : "";
  const latestBody = latestUpdate ? latestUpdate.body.trim() : "";
  const overviewTruncated = doc.length > maxOverviewChars;
  const latestTruncated = latestBody.length > maxUpdateChars;
  if (metaParts.length > 0) lines.push(metaParts.join(" · "));
  lines.push(
    `Exact counts (fresh right now): updates=${updateCount}${latestUpdate ? (latestTruncated ? " (latest truncated)" : " (latest full)") : ""}, overview=${doc.length}ch${doc ? (overviewTruncated ? " (truncated)" : " (full)") : ""}, openTasks=${open.length}${open.length > maxBriefTasks ? ` (showing ${maxBriefTasks})` : " (all shown)"}, doneTasks=${done}, boardMessages=${board.messages.length}, pinnedDirectives=${board.pinned.length}, overviewComments=${overviewCommentsCount}, docs=${projectPages.length}, links=${resourceLinks.length}, artifacts=${projectArtifacts.length}, notes=${projectNotes.length}.`,
    "Completeness: sections at 0 or marked (full)/(all shown) are complete as of this turn — do NOT re-query them via get_overview, list_project_updates, list_tasks, list_board_messages, list_artifacts, list_project_notes, or list_overview_comments."
  );

  // 1. Latest Project Update ("最新进展")
  if (canViewOverview) {
    lines.push("", "## 1. Latest Project Update");
    if (!latestUpdate) {
      lines.push("(No project updates posted yet)");
    } else {
      const healthLabel = PROJECT_HEALTH[latestUpdate.health] ?? latestUpdate.health;
      const authorLabel = latestUpdate.name ? `${latestUpdate.name}, ` : "";
      const moreNote = updateCount > 1 ? ` (${updateCount} total updates; call list_project_updates for earlier history)` : "";
      lines.push(`[${healthLabel}] ${authorLabel}${latestUpdate.createdAt.slice(0, 16)}${moreNote}`);
      if (latestTruncated) {
        lines.push(latestBody.slice(0, maxUpdateChars).trimEnd());
        lines.push(`…(truncated ${latestBody.length - maxUpdateChars} chars; call list_project_updates for full text)`);
      } else {
        lines.push(latestBody);
      }
    }
  }

  // 2. Project Overview Summary
  lines.push("", "## 2. Project Overview");
  if (!canViewOverview) {
    lines.push("(Overview access restricted)");
  } else if (!doc) {
    lines.push(project.description ? project.description : "(No overview text yet)");
  } else if (overviewTruncated) {
    lines.push(doc.slice(0, maxOverviewChars).trimEnd());
    lines.push(`…(truncated ${doc.length - maxOverviewChars} chars; call get_overview to read the full document)`);
  } else {
    lines.push(doc);
  }

  // 3. Live Project Message Board: Pinned Directives, Open Help/Relay Requests, Playbook Notes & Handoffs
  lines.push("", "## 3. Project Message Board (Directives, Open Help & Recent Notes)");
  if (board.pinned.length > 0) {
    lines.push("Active pinned directives (acknowledge with react_board_message(messageId, \"✅\") once read):");
    for (const msg of board.pinned) {
      const acks = msg.reactions.find((r) => r.emoji === "✅")?.users.map((u) => u.name) ?? [];
      const ackNote = acks.length ? ` [✅ ${acks.join(", ")}]` : " [no ✅ yet]";
      const tag = msg.kind === "directive" ? "DIRECTIVE" : "PIN";
      lines.push(`- [${tag} id=${msg.id}] ${msg.author.name} (${msg.createdAt.slice(0, 16)})${ackNote}: ${msg.body.replace(/\s+/g, " ").slice(0, 500)}`);
    }
  } else {
    lines.push("- No active pinned directives.");
  }
  const openHelps = board.messages.filter((m) => m.kind === "help" && !m.resolvedAt && !m.pinnedAt);
  if (openHelps.length > 0) {
    lines.push("Open help / relay requests (pick up if you have the capability, then resolve via pin_board_message(messageId, { resolved: true })):");
    for (const msg of openHelps.slice(-8)) {
      lines.push(`- [HELP id=${msg.id}] ${msg.author.name} (${msg.createdAt.slice(0, 16)}): ${msg.body.replace(/\s+/g, " ").slice(0, 360)}`);
    }
  }
  const recent = board.messages.slice(-MAX_RECENT_BOARD);
  if (recent.length > 0) {
    lines.push("Recent board messages:");
    for (const msg of recent) {
      const kindTag = msg.kind !== "note" ? `[${msg.kind}] ` : "";
      const resolvedTag = msg.resolvedAt ? "[resolved] " : "";
      const threadNote = msg.replyCount > 0 ? ` (${msg.replyCount} replies)` : "";
      lines.push(`- ${kindTag}${resolvedTag}[id=${msg.id}] ${msg.author.name} (${msg.createdAt.slice(0, 16)})${threadNote}: ${msg.body.replace(/\s+/g, " ").slice(0, 260)}`);
    }
  }

  // 4. Live Concurrent Agents & Claims
  lines.push("", "## 4. Active Concurrent Agents & Claims");
  const activeLines: string[] = [];
  for (const run of runningRows) {
    const task = run.issueId ? issueById.get(run.issueId) : undefined;
    const who = run.personal === 1 ? `${run.ownerName ?? "Member"}'s agent` : (run.agentName ?? "Agent");
    activeLines.push(`- ${who} [running]${task ? ` on ${task.identifier} ${task.title}` : " (project chat)"}`);
  }
  for (const mcp of mcpAgents) {
    const task = mcp.focusIssueId ? issueById.get(mcp.focusIssueId) : undefined;
    activeLines.push(`- ${mcp.agentName} [MCP active ${mcp.lastSeenAt.slice(11, 16)}]${task ? ` on ${task.identifier}` : ""}`);
  }
  for (const issue of open) {
    if (issue.claimedBy) {
      activeLines.push(`- Claim lock on ${issue.identifier} (${issue.claimedAgentName ?? issue.claimedBy}${issue.claimExpiresAt ? `, expires ${issue.claimExpiresAt.slice(0, 16)}` : ""})`);
    }
  }
  if (activeLines.length === 0) lines.push("- No other active runs or locks.");
  else lines.push(...activeLines);

  // 5. Milestones & Tasks Panorama
  lines.push(
    "",
    `## 5. Tasks (${open.length} open: ${inProgress} in progress, ${todo} todo; ${done} done, ${canceled} canceled)`
  );
  if (milestones.length > 0) {
    lines.push("Milestones:");
    for (const ms of milestones) {
      lines.push(`- ${ms.name}${ms.targetDate ? ` (target ${ms.targetDate})` : ""}${ms.description ? `: ${ms.description.slice(0, 120)}` : ""}`);
    }
  }
  if (open.length === 0) {
    lines.push("- (no open tasks)");
  } else {
    for (const issue of open.slice(0, maxBriefTasks)) {
      const priority = PRIORITY_META[issue.priority]?.label ?? "No priority";
      const assignees = issue.assignees.map((a) => a.displayName).join(", ");
      const labelText = issue.labels.map((l) => `#${l.name}`).join(" ");
      const runText = taskRunLine(issue, false, input.viewerId);
      const meta = [
        STATUS_META[issue.status].label,
        priority,
        assignees ? `@${assignees}` : "",
        runText ? `run:${runText}` : "",
        labelText,
      ]
        .filter(Boolean)
        .join(", ");
      lines.push(`- ${issue.identifier} ${issue.title} [${meta}]`);
    }
    if (open.length > maxBriefTasks) {
      lines.push(`- …and ${open.length - maxBriefTasks} more open tasks (call list_tasks / list_project_tasks)`);
    }
  }

  // 6. Documents, Resource Links & Published Artifacts
  lines.push("", "## 6. Project Documents, Links & Artifacts");
  if (projectPages.length === 0 && resourceLinks.length === 0 && projectArtifacts.length === 0) {
    lines.push("- (none yet)");
  } else {
    for (const page of projectPages.slice(0, 20)) {
      lines.push(`- Doc: ${page.title} (id=${page.id}${page.shared ? "" : ", private"})`);
    }
    for (const link of resourceLinks.slice(0, 15)) {
      lines.push(`- Link: ${link.title}${link.url ? ` (${link.url})` : ""}`);
    }
    for (const art of projectArtifacts.slice(-15)) {
      const kb = art.sizeBytes < 1024 ? `${art.sizeBytes}B` : `${(art.sizeBytes / 1024).toFixed(1)}KB`;
      lines.push(`- Artifact: ${art.name} (${kb}, id=${art.id}${art.agentLabel ? `, by ${art.agentLabel}` : ""})`);
    }
  }

  if (projectNotes.length > 0) {
    lines.push("", "## 7. Settled Decisions & Ruled-Out Approaches");
    for (const note of projectNotes) {
      const tag = note.kind === "decision" ? "Decision" : "Ruled out";
      const taskRef = note.sourceTask ? ` (${note.sourceTask})` : "";
      lines.push(`- [${tag}] ${note.title}${taskRef}${note.reason ? `: ${note.reason.slice(0, 260)}` : ""}`);
    }
  }

  return {
    projectId: project.id,
    projectKey: project.key,
    projectName: project.name,
    paused,
    text: lines.join("\n"),
    counts: { todo, in_progress: inProgress, done, canceled, open: open.length },
    pinnedCount: board.pinned.length,
    activeAgentCount: runningRows.length + mcpAgents.length,
  };
}
