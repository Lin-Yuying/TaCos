import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentRuns, artifacts, projects, workspaceAgents, users } from "@/db/schema";
import { PRIORITY_META, STATUS_META } from "@/lib/constants";
import { getProject, listIssues, type IssueWithLabels } from "@/lib/issues";
import { listActiveMcpAgents } from "@/lib/mcp-presence";
import { listPages } from "@/lib/pages";
import { listBoardMessages } from "@/lib/project-board";
import { isProjectPaused, readRawProjectProperties } from "@/lib/project-pause-guard";
import { taskRunLine } from "@/lib/task-run-line";

const MAX_OVERVIEW_CHARS = 2_400;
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
 * Compact 5-section panoramic project situational brief shared by:
 * - internal Runner / API `agentContext` (src/lib/ai.ts)
 * - internal agent tool `get_project_brief` (src/lib/agent-tools.ts)
 * - external MCP tool `get_project_brief` & Resource `tacos://projects/{key}/brief`
 */
export async function buildProjectBrief(input: {
  workspaceId: string;
  projectId: string;
  viewerId?: string | null;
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

  const [issues, board, pages] = await Promise.all([
    listIssues(input.workspaceId, {
      projectId: project.id,
      ...(input.viewerId ? { viewerId: input.viewerId } : {}),
    }),
    listBoardMessages(input.workspaceId, project.id, input.viewerId ?? null),
    input.viewerId ? listPages(input.workspaceId, input.viewerId) : Promise.resolve([]),
  ]);

  const projectPages = pages.filter((p) => p.projectId === project.id && p.shared);
  const projectArtifacts = db
    .select({
      id: artifacts.id,
      name: artifacts.name,
      sizeBytes: artifacts.sizeBytes,
      agentLabel: artifacts.agentLabel,
      createdAt: artifacts.createdAt,
    })
    .from(artifacts)
    .where(and(eq(artifacts.workspaceId, input.workspaceId), eq(artifacts.projectId, project.id)))
    .all();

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
  } else if (typeof rawProps.status === "string" && rawProps.status) {
    lines.push(`Status: ${rawProps.status}`);
  }

  // 1. Project Overview Summary
  const doc = (projectRow?.doc ?? "").trim();
  lines.push("", "## 1. Project Overview");
  if (!doc) {
    lines.push("(No overview text yet)");
  } else if (doc.length > MAX_OVERVIEW_CHARS) {
    lines.push(doc.slice(0, MAX_OVERVIEW_CHARS).trimEnd());
    lines.push(`…(truncated ${doc.length - MAX_OVERVIEW_CHARS} chars; call get_overview to read the full document)`);
  } else {
    lines.push(doc);
  }

  // 2. Pinned Board Directives + Recent Messages
  lines.push("", "## 2. Project Message Board (Pinned Directives & Recent Updates)");
  if (board.pinned.length > 0) {
    lines.push("Pinned directives (acknowledge with react_board_message(messageId, \"✅\") once read):");
    for (const msg of board.pinned) {
      const acks = msg.reactions.find((r) => r.emoji === "✅")?.users.map((u) => u.name) ?? [];
      const ackNote = acks.length ? ` [✅ ${acks.join(", ")}]` : " [no ✅ yet]";
      lines.push(`- [PIN id=${msg.id}] ${msg.author.name} (${msg.createdAt.slice(0, 16)})${ackNote}: ${msg.body.replace(/\s+/g, " ").slice(0, 500)}`);
    }
  } else {
    lines.push("- No pinned directives.");
  }
  const recent = board.messages.slice(-MAX_RECENT_BOARD);
  if (recent.length > 0) {
    lines.push("Recent board messages:");
    for (const msg of recent) {
      const threadNote = msg.replyCount > 0 ? ` (${msg.replyCount} replies)` : "";
      lines.push(`- [id=${msg.id}] ${msg.author.name} (${msg.createdAt.slice(0, 16)})${threadNote}: ${msg.body.replace(/\s+/g, " ").slice(0, 260)}`);
    }
  }

  // 3. Live Concurrent Agents & Claims
  lines.push("", "## 3. Active Concurrent Agents & Claims");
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

  // 4. Tasks Panorama
  lines.push(
    "",
    `## 4. Tasks (${open.length} open: ${inProgress} in progress, ${todo} todo; ${done} done, ${canceled} canceled)`
  );
  if (open.length === 0) {
    lines.push("- (no open tasks)");
  } else {
    for (const issue of open.slice(0, MAX_BRIEF_TASKS)) {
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
    if (open.length > MAX_BRIEF_TASKS) {
      lines.push(`- …and ${open.length - MAX_BRIEF_TASKS} more open tasks (call list_tasks / list_project_tasks)`);
    }
  }

  // 5. Shared Documents & Published Artifacts
  lines.push("", "## 5. Shared Project Documents & Published Artifacts");
  if (projectPages.length === 0 && projectArtifacts.length === 0) {
    lines.push("- (none yet)");
  } else {
    for (const page of projectPages.slice(0, 20)) {
      lines.push(`- Doc: ${page.title} (id=${page.id})`);
    }
    for (const art of projectArtifacts.slice(-15)) {
      const kb = art.sizeBytes < 1024 ? `${art.sizeBytes}B` : `${(art.sizeBytes / 1024).toFixed(1)}KB`;
      lines.push(`- Artifact: ${art.name} (${kb}, id=${art.id}${art.agentLabel ? `, by ${art.agentLabel}` : ""})`);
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
