import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { version as packageVersion } from "../package.json";
import { z } from "zod";
import {
  addComment,
  addDependency,
  assertSeesIssue,
  claimIssue,
  countIssuesByStatus,
  createIssue,
  createLabel,
  createProject,
  deleteIssue,
  findIssueRow,
  findTrashedIssueRow,
  getIssueDetail,
  getProject,
  listIssuesPage,
  listLabels,
  listMembers,
  listProjectMembers,
  listProjects,
  normalizePriority,
  normalizeStatus,
  PRIORITY_NAMES,
  releaseIssue,
  removeDependency,
  reportBlocker,
  resolveAssigneeId,
  resolveAssigneeIds,
  restoreIssue,
  reviewIssue,
  toggleCommentReaction,
  toggleOverviewCommentReaction,
  updateIssue,
  updateProject,
  type Priority,
  type Project,
  type ReminderPreset,
  type Status,
} from "../src/lib/issues";
import { listIssueFieldValues, setTaskFieldValuesByName } from "../src/lib/task-fields";
import type { Recurrence } from "../src/lib/constants";
import { addPageComment, listPageComments, togglePageCommentReaction } from "../src/lib/page-comments";
import { applyDocEdits } from "../src/lib/doc-edits";
import { listWorkspaceActivity, type ActivityActorKind, type ActivityObjectType, type ActivityScope } from "../src/lib/activity";
import {
  createPage,
  getPage,
  getPageUnfiltered,
  recordPageRead,
  listAllPageSummaries,
  listPageSummaries,
  pageAuthor,
  updatePage,
  type DocPage,
} from "../src/lib/pages";
import { pageLimit, paginateList, paginateListDesc } from "../src/lib/pagination";
import { assertProjectNotPaused } from "../src/lib/project-pause-guard";
import { buildProjectBrief } from "../src/lib/project-brief";
import { PROJECT_HEALTH } from "../src/lib/project-overview-details";
import {
  countProjectOverviewUpdates,
  listProjectOverviewUpdates,
  listProjectOverviewUpdatesUnfiltered,
  publishProjectOverviewUpdate,
  readProjectOverviewDetails,
} from "../src/lib/project-overview-store";
import { recordMcpPresence, sanitizeAgentName } from "../src/lib/mcp-presence";
import { searchWorkspace } from "../src/lib/search";
import {
  listBoardMessages,
  postBoardMessage,
  toggleBoardMessageReaction,
  togglePinBoardMessage,
  toggleResolveBoardMessage,
} from "../src/lib/project-board";
import { fetchArtifact, listProjectArtifacts, publishArtifact } from "../src/lib/artifacts";

export type McpActor = { kind: "key"; label: string; via: "api" | "mcp" };

export type CreateMcpServerOptions = {
  workspaceId: string;
  actor: McpActor;
  // A read-scoped API key (or TACOS_MCP_READ_ONLY=1) registers only read tools.
  readOnly: boolean;
  // null means every project in the workspace.
  allowedProjectIds: string[] | null;
  // The key creator; applies the workspace task-visibility rule. Null = trusted stdio.
  viewerId: string | null;
  // TACOS_MCP_TOOLS: when set, only these tool names register.
  toolFilter: string[] | null;
  // The person behind an API key. The local stdio server has no person, so tools
  // that must act as someone (claim, review, blockers, project ownership) refuse.
  userId: string | null;
  // Optional caller-declared agent identity (from X-TaCos-Agent-Name or TACOS_AGENT_NAME).
  agentName?: string | null;
};

export const MCP_READ_TOOL_NAMES = [
  "list_issues",
  "get_issue",
  "list_labels",
  "list_projects",
  "list_members",
  "get_project",
  "get_project_brief",
  "get_overview",
  "list_project_updates",
  "list_activity",
  "search_workspace",
  "list_project_tasks",
  "list_pages",
  "get_page",
  "list_page_comments",
  "list_board_messages",
  "list_artifacts",
  "fetch_artifact",
] as const;

export const MCP_WRITE_TOOL_NAMES = [
  "create_issue",
  "update_issue",
  "delete_issue",
  "add_comment",
  "create_label",
  "create_project",
  "update_project",
  "post_project_update",
  "set_task_fields",
  "add_dependency",
  "remove_dependency",
  "claim_issue",
  "release_issue",
  "set_review_state",
  "report_blocker",
  "restore_issue",
  "create_page",
  "update_page",
  "edit_doc",
  "add_page_comment",
  "post_board_message",
  "pin_board_message",
  "react_board_message",
  "react_comment",
  "publish_artifact",
] as const;

const STATUS_HELP =
  "todo, in_progress, done, canceled (aliases like 'in progress', 'completed', 'cancelled' also work)";
const PRIORITY_HELP = "none (0), low (1), medium (2), high (3), urgent (4)";

function ok(data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function fail(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

async function guard(fn: () => Promise<ReturnType<typeof ok>>) {
  try {
    return await fn();
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

function parseStatus(value?: string): Status | undefined {
  if (value === undefined) return undefined;
  const status = normalizeStatus(value);
  if (!status) throw new Error(`Invalid status "${value}". Valid statuses: ${STATUS_HELP}`);
  return status;
}

function parsePriority(value?: string | number): Priority | undefined {
  if (value === undefined) return undefined;
  const priority = normalizePriority(value);
  if (priority === null) throw new Error(`Invalid priority "${value}". Valid priorities: ${PRIORITY_HELP}`);
  return priority;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const createAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const updateAnnotations = { ...createAnnotations, idempotentHint: true };
const deleteAnnotations = { ...createAnnotations, destructiveHint: true };

const itemSchema = z.record(z.string(), z.unknown());

export function createMcpServer(options: CreateMcpServerOptions): McpServer {
  const { workspaceId, actor, readOnly, allowedProjectIds, toolFilter, viewerId, userId } = options;
  const effectiveAgentName = sanitizeAgentName(options.agentName) ?? actor.label;
  const presenceKey = `mcp:${actor.label}:${effectiveAgentName}`;
  const server = new McpServer({ name: "tacos", version: packageVersion });

  function touchPresence(projectId?: string | null, focusIssueId?: string | null) {
    recordMcpPresence({
      workspaceId,
      actorKey: presenceKey,
      projectId: projectId ?? null,
      agentName: effectiveAgentName,
      focusIssueId,
    });
  }

  async function assertIssueWritable(idOrIdentifier: string): Promise<void> {
    await assertIssueAllowed(idOrIdentifier);
    const row = await findIssueRow(workspaceId, idOrIdentifier);
    if (row) {
      assertProjectNotPaused(workspaceId, row.projectId);
      touchPresence(row.projectId, row.id);
    }
  }

  function enabled(name: string): boolean {
    if (toolFilter !== null && !toolFilter.includes(name)) return false;
    if (readOnly && !(MCP_READ_TOOL_NAMES as readonly string[]).includes(name)) return false;
    return true;
  }

  function projectAllowedError(projectKey: string): Error {
    return new Error(
      `Project "${projectKey}" is outside this MCP server's project allowlist.`
    );
  }

  async function resolveProject(project?: string) {
    const projects = await listProjects(workspaceId, viewerId ?? undefined);
    const allowed =
      allowedProjectIds === null
        ? projects
        : projects.filter((entry) => allowedProjectIds.includes(entry.id));
    if (!project) {
      if (allowed.length === 0) {
        throw new Error("This workspace has no projects yet — create one in the web UI first.");
      }
      return allowed[0];
    }
    const found = await getProject(workspaceId, project, viewerId ?? undefined);
    if (!found) throw new Error(`Project "${project}" not found`);
    if (allowedProjectIds !== null && !allowedProjectIds.includes(found.id)) {
      throw projectAllowedError(found.key);
    }
    return found;
  }

  // A task route names the task, so the allowlist is checked before any write. A missing
  // task is left to the business call, which owns that error message.
  async function assertIssueAllowed(idOrIdentifier: string): Promise<void> {
    if (viewerId) await assertSeesIssue(workspaceId, idOrIdentifier, viewerId);
    if (allowedProjectIds === null) return;
    const row = await findIssueRow(workspaceId, idOrIdentifier);
    if (!row) return;
    if (!allowedProjectIds.includes(row.projectId)) {
      const project = await getProject(workspaceId, row.projectId, viewerId ?? undefined);
      throw projectAllowedError(project?.key ?? row.projectId);
    }
  }

  // Some actions belong to a person (a claim, a review, a blocker, a project lead).
  // The HTTP endpoint knows the key's person; the stdio server does not.
  function requirePerson(tool: string): string {
    if (userId) return userId;
    throw new Error(
      `${tool} needs a signed-in person. Use /api/mcp with an API key that belongs to a workspace member, or the web UI.`
    );
  }

  // A scoped server can work inside its allowlist; a new project would be outside it.
  function assertCanCreateProject(): void {
    if (allowedProjectIds === null) return;
    throw new Error(
      "This MCP server is limited to a project allowlist and cannot create projects. Use a server with all projects, or create the project in the web UI."
    );
  }

  function stripDoc(project: Project & { doc?: string }): Project {
    const { doc, ...meta } = project;
    void doc;
    return meta;
  }

  async function projectPayload(project: Project) {
    const [members, taskCounts] = await Promise.all([
      listProjectMembers(workspaceId, project.id),
      countIssuesByStatus(workspaceId, project.id),
    ]);
    return { ...project, members, memberCount: members.length, taskCounts };
  }

  // A page in a project follows the server's allowlist; a shared workspace page (no project)
  // stays readable, while standalone private notes never leak to project-scoped keys.
  async function assertPageAllowed(page: Pick<DocPage, "projectId" | "shared">): Promise<void> {
    if (allowedProjectIds === null) return;
    if (!page.projectId) {
      if (!page.shared) {
        throw new Error("Personal private documents outside a project are outside this MCP server's project allowlist.");
      }
      return;
    }
    if (allowedProjectIds.includes(page.projectId)) return;
    const project = await getProject(workspaceId, page.projectId, viewerId ?? undefined);
    throw projectAllowedError(project?.key ?? page.projectId);
  }

  // The HTTP server reads pages as the key's person; stdio has no person and, like its
  // issue tools, reads every page in the workspace.
  async function readablePage(id: string): Promise<DocPage> {
    const page = viewerId
      ? await getPage(workspaceId, id, viewerId)
      : await getPageUnfiltered(workspaceId, id);
    if (!page || !page.agentReadable) throw new Error(`Page "${id}" not found`);
    await assertPageAllowed(page);
    const { getDb } = await import("../src/db/client");
    const ownerRow = viewerId
      ? (getDb().$client.prepare("SELECT display_name AS displayName FROM users WHERE id = ?").get(viewerId) as { displayName: string } | undefined)
      : undefined;
    void recordPageRead({
      workspaceId,
      pageId: page.id,
      viewerId: viewerId ? `mcp:${viewerId}` : "mcp:local",
      viewerKind: "agent",
      viewerName: "MCP Agent",
      ownerName: ownerRow?.displayName ?? null,
    }).catch(() => {});
    return page;
  }

  async function visiblePageSummaries(filter: { parentId?: string; projectId?: string; q?: string }) {
    const pages = (viewerId
      ? await listPageSummaries(workspaceId, viewerId, filter)
      : await listAllPageSummaries(workspaceId, filter)).filter((page) => page.agentReadable);
    return allowedProjectIds === null
      ? pages
      : pages.filter(
          (page) =>
            (page.projectId === null && page.shared) ||
            (page.projectId !== null && allowedProjectIds.includes(page.projectId))
        );
  }

  async function pagePayload(page: DocPage) {
    return { ...page, author: await pageAuthor(page.createdBy) };
  }

  if (enabled("list_issues")) {
    server.registerTool(
      "list_issues",
      {
        title: "List issues",
        description:
          "List issues, newest activity first, grouped by status. Filter by status, priority, project, assignee, text query, or label. Pass the previous nextCursor to read the next page.",
        inputSchema: {
          status: z.string().optional().describe(`Filter by status: ${STATUS_HELP}, or "active" (todo + in_progress), or "all"`),
          priority: z.union([z.string(), z.number()]).optional().describe(`Filter by priority: ${PRIORITY_HELP}`),
          project: z.string().optional().describe("Project key, e.g. CORE"),
          assignee: z.string().optional().describe('Filter by assignee: username, "me" is not supported (agents have no account), or "none" for unassigned'),
          q: z.string().optional().describe("Free-text search across title, description, and identifier"),
          label: z.string().optional().describe("Filter by label name"),
          limit: z.number().optional().describe("Max results (default 100, max 200)"),
          cursor: z.string().optional().describe("Opaque cursor from the previous call's nextCursor"),
        },
        outputSchema: z.looseObject({
          count: z.number(),
          total: z.number(),
          issues: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ status, priority, project, assignee, q, label, limit, cursor }) =>
        guard(async () => {
          const resolved = project ? await resolveProject(project) : undefined;
          let assigneeId: string | null | undefined;
          if (assignee === "none") {
            assigneeId = null;
          } else if (assignee) {
            assigneeId = await resolveAssigneeId(workspaceId, assignee);
          }
          const page = await listIssuesPage(workspaceId, {
            status: status === "active" || status === "all" ? status : parseStatus(status),
            priority: parsePriority(priority),
            q,
            label,
            projectId: resolved?.id,
            projectIds: allowedProjectIds ?? undefined,
            viewerId: viewerId ?? undefined,
            assigneeId,
            limit: limit !== undefined ? pageLimit(limit, 100) : undefined,
            cursor,
          });
          return ok({
            count: page.items.length,
            total: page.total,
            issues: page.items.map((issue) => ({
              ...issue,
              priorityLabel: PRIORITY_NAMES[issue.priority],
            })),
            nextCursor: page.nextCursor,
          });
        })
    );
  }

  if (enabled("get_issue")) {
    server.registerTool(
      "get_issue",
      {
        title: "Get issue",
        description: "Get one issue with its labels, assignee, comments, and full activity timeline.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
        },
        outputSchema: z.looseObject({
          id: z.string(),
          identifier: z.string(),
          title: z.string(),
          status: z.string(),
          priority: z.number(),
          projectId: z.string(),
          comments: z.array(itemSchema),
          events: z.array(itemSchema),
          fields: z.record(z.string(), z.string()),
        }),
        annotations: readAnnotations,
      },
      async ({ id }) =>
        guard(async () => {
          await assertIssueAllowed(id);
          const detail = await getIssueDetail(workspaceId, id, viewerId ?? undefined);
          if (!detail) throw new Error(`Issue "${id}" not found`);
          return ok({
            ...detail.issue,
            priorityLabel: PRIORITY_NAMES[detail.issue.priority],
            comments: detail.comments,
            events: detail.events,
            fields: await listIssueFieldValues(workspaceId, detail.issue.id),
          });
        })
    );
  }

  if (enabled("create_issue")) {
    server.registerTool(
      "create_issue",
      {
        title: "Create issue",
        description: "Create a new issue in a project. Labels that do not exist yet are created automatically.",
        inputSchema: {
          title: z.string().describe("Short, imperative summary"),
          description: z.string().optional().describe("Longer description (plain text or markdown)"),
          project: z.string().optional().describe("Project key (defaults to the first project), e.g. CORE"),
          status: z.string().optional().describe(`Initial status, default "todo". Valid: ${STATUS_HELP}`),
          priority: z.union([z.string(), z.number()]).optional().describe(`Valid: ${PRIORITY_HELP}`),
          assignee: z.string().optional().describe("Single assignee username or display name, e.g. alex"),
          assignees: z
            .array(z.string())
            .optional()
            .describe("Assign several people at once; takes precedence over assignee"),
          labels: z.array(z.string()).optional().describe("Label names to attach"),
          dueDate: z.string().optional().describe("Due date as YYYY-MM-DD"),
          reminder: z
            .enum(["12h", "1d", "3d", "5d", "7d"])
            .optional()
            .describe("How long before the due date to remind"),
          recurrence: z
            .enum(["daily", "weekly", "monthly"])
            .optional()
            .describe("Open the next occurrence when this task is marked done"),
          parent: z
            .string()
            .optional()
            .describe("Identifier of the parent task. The subtask stays in that task's project."),
          dedupKey: z
            .string()
            .optional()
            .describe("Optional idempotency key; creating again with the same key merges labels onto the existing open task."),
        },
        annotations: createAnnotations,
      },
      async ({ title, description, project, status, priority, assignee, assignees, labels, dueDate, reminder, recurrence, parent, dedupKey }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          const assigneeValues = assignees ?? (assignee ? [assignee] : []);
          const detail = await createIssue(
            workspaceId,
            {
              title,
              description,
              project: resolved.key,
              status: parseStatus(status) ?? "todo",
              priority: parsePriority(priority) ?? 0,
              assigneeIds: await resolveAssigneeIds(workspaceId, assigneeValues),
              labelNames: labels,
              dueDate,
              reminder,
              recurrence: recurrence ?? null,
              parent,
              dedupKey,
            },
            actor
          );
          return ok({ ...detail.issue, priorityLabel: PRIORITY_NAMES[detail.issue.priority] });
        })
    );
  }

  if (enabled("update_issue")) {
    server.registerTool(
      "update_issue",
      {
        title: "Update issue",
        description: "Update an issue's title, description, status, priority, assignees, or labels (pass the full list of label names).",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          title: z.string().optional(),
          description: z.string().optional(),
          status: z.string().optional().describe(`Valid: ${STATUS_HELP}`),
          priority: z.union([z.string(), z.number()]).optional().describe(`Valid: ${PRIORITY_HELP}`),
          assignee: z.string().optional().describe("Single assignee username or display name; empty string to unassign"),
          assignees: z
            .array(z.string())
            .optional()
            .describe("Full replacement list of assignees; empty array to unassign"),
          labels: z.array(z.string()).optional().describe("Full replacement list of label names"),
          dueDate: z
            .string()
            .optional()
            .describe("Due date as YYYY-MM-DD; empty string clears it"),
          reminder: z
            .string()
            .optional()
            .describe("How long before the due date to remind: 12h, 1d, 3d, 5d, 7d; empty string clears it"),
          recurrence: z
            .string()
            .optional()
            .describe("daily, weekly or monthly; empty string clears it"),
          parent: z
            .string()
            .optional()
            .describe("Identifier of the parent task. Empty string detaches this task."),
        },
        annotations: updateAnnotations,
      },
      async ({ id, title, description, status, priority, assignee, assignees, labels, dueDate, reminder, recurrence, parent }) =>
        guard(async () => {
          await assertIssueWritable(id);
          let assigneeIds: string[] | undefined;
          if (assignees !== undefined) {
            assigneeIds = await resolveAssigneeIds(
              workspaceId,
              assignees.filter((value) => value.trim() !== "")
            );
          } else if (assignee !== undefined) {
            assigneeIds =
              assignee === "" ? [] : await resolveAssigneeIds(workspaceId, [assignee]);
          }
          const detail = await updateIssue(
            workspaceId,
            id,
            {
              title,
              description,
              status: parseStatus(status),
              priority: parsePriority(priority),
              assigneeIds,
              labelNames: labels,
              dueDate:
                dueDate === undefined ? undefined : dueDate === "" ? null : dueDate,
              reminder:
                reminder === undefined
                  ? undefined
                  : reminder === ""
                    ? null
                    : (reminder as ReminderPreset),
              recurrence:
                recurrence === undefined
                  ? undefined
                  : recurrence === ""
                    ? null
                    : (recurrence as Recurrence),
              parent,
            },
            actor
          );
          return ok({ ...detail.issue, priorityLabel: PRIORITY_NAMES[detail.issue.priority] });
        })
    );
  }

  if (enabled("delete_issue")) {
    server.registerTool(
      "delete_issue",
      {
        title: "Delete issue",
        description: "Permanently delete an issue along with its comments and history.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
        },
        annotations: deleteAnnotations,
      },
      async ({ id }) =>
        guard(async () => {
          await assertIssueWritable(id);
          return ok({ deleted: (await deleteIssue(workspaceId, id, actor)).identifier });
        })
    );
  }

  if (enabled("add_comment")) {
    server.registerTool(
      "add_comment",
      {
        title: "Add comment",
        description: "Post a comment on an issue, e.g. to report progress or results. Shows in the web UI timeline attributed to the MCP agent.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          body: z.string().describe("Comment text"),
        },
        annotations: createAnnotations,
      },
      async ({ id, body }) =>
        guard(async () => {
          await assertIssueWritable(id);
          const detail = await addComment(workspaceId, id, body, actor);
          return ok({
            comment: detail.comments[detail.comments.length - 1],
            issue: detail.issue,
          });
        })
    );
  }

  if (enabled("list_labels")) {
    server.registerTool(
      "list_labels",
      {
        title: "List labels",
        description: "List issue labels in the workspace, one page at a time.",
        inputSchema: {
          limit: z.number().optional().describe("Max results (default 50, max 200)"),
          cursor: z.string().optional().describe("Opaque cursor from the previous call's nextCursor"),
        },
        outputSchema: z.looseObject({
          labels: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ limit, cursor }) =>
        guard(async () => {
          const labels = await listLabels(workspaceId);
          const { page, nextCursor } = paginateList(
            labels,
            pageLimit(limit),
            cursor,
            (label) => ({ k: label.name, id: label.id }),
            (a, b) => compareText(a.name, b.name) || compareText(a.id, b.id)
          );
          return ok({ labels: page, nextCursor });
        })
    );
  }

  if (enabled("create_label")) {
    server.registerTool(
      "create_label",
      {
        title: "Create label",
        description: "Create a new label with a hex color like #5e6ad2 (picked automatically when omitted).",
        inputSchema: {
          name: z.string(),
          color: z.string().optional().describe("Hex color like #eb5757"),
        },
        annotations: createAnnotations,
      },
      async ({ name, color }) =>
        guard(async () => ok({ ...(await createLabel(workspaceId, { name, color })) }))
    );
  }

  if (enabled("list_projects")) {
    server.registerTool(
      "list_projects",
      {
        title: "List projects",
        description: "List projects in the workspace with their keys (used as issue identifier prefixes), one page at a time.",
        inputSchema: {
          limit: z.number().optional().describe("Max results (default 50, max 200)"),
          cursor: z.string().optional().describe("Opaque cursor from the previous call's nextCursor"),
        },
        outputSchema: z.looseObject({
          projects: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ limit, cursor }) =>
        guard(async () => {
          const projects = await listProjects(workspaceId, viewerId ?? undefined);
          const allowed =
            allowedProjectIds === null
              ? projects
              : projects.filter((project) => allowedProjectIds.includes(project.id));
          const { page, nextCursor } = paginateList(
            allowed,
            pageLimit(limit),
            cursor,
            (project) => ({ k: project.key, id: project.id }),
            (a, b) => compareText(a.key, b.key) || compareText(a.id, b.id)
          );
          return ok({ projects: page, nextCursor });
        })
    );
  }

  if (enabled("list_members")) {
    server.registerTool(
      "list_members",
      {
        title: "List members",
        description: "List workspace members — useful for looking up usernames to assign issues, one page at a time.",
        inputSchema: {
          limit: z.number().optional().describe("Max results (default 50, max 200)"),
          cursor: z.string().optional().describe("Opaque cursor from the previous call's nextCursor"),
        },
        outputSchema: z.looseObject({
          members: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ limit, cursor }) =>
        guard(async () => {
          const members = await listMembers(workspaceId);
          const { page, nextCursor } = paginateList(
            members,
            pageLimit(limit),
            cursor,
            (member) => ({ k: member.username, id: member.id }),
            (a, b) => compareText(a.username, b.username) || compareText(a.id, b.id)
          );
          return ok({ members: page, nextCursor });
        })
    );
  }

  if (enabled("get_project")) {
    server.registerTool(
      "get_project",
      {
        title: "Get project",
        description:
          "Get one project with its members and task counts. Defaults to the first project this server may use.",
        inputSchema: {
          project: z
            .string()
            .optional()
            .describe("Project key (e.g. CORE) or id; defaults to the first available project"),
        },
        outputSchema: z.looseObject({
          id: z.string(),
          key: z.string(),
          name: z.string(),
          description: z.string(),
          members: z.array(itemSchema),
          memberCount: z.number(),
          taskCounts: itemSchema,
        }),
        annotations: readAnnotations,
      },
      async ({ project }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          return ok(await projectPayload(stripDoc(resolved)));
        })
    );
  }

  if (enabled("list_project_tasks")) {
    server.registerTool(
      "list_project_tasks",
      {
        title: "List project tasks",
        description:
          "List one project's tasks with the same filters as list_issues. Pass the previous nextCursor to read the next page.",
        inputSchema: {
          project: z
            .string()
            .optional()
            .describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          status: z
            .string()
            .optional()
            .describe(`Filter by status: ${STATUS_HELP}, or "active" (todo + in_progress), or "all"`),
          priority: z.union([z.string(), z.number()]).optional().describe(`Filter by priority: ${PRIORITY_HELP}`),
          assignee: z.string().optional().describe('Assignee username, or "none" for unassigned'),
          q: z.string().optional().describe("Free-text search across title, description, and identifier"),
          label: z.string().optional().describe("Filter by label name"),
          limit: z.number().optional().describe("Max results (default 100, max 200)"),
          cursor: z.string().optional().describe("Opaque cursor from the previous call's nextCursor"),
        },
        outputSchema: z.looseObject({
          project: z.string(),
          count: z.number(),
          total: z.number(),
          issues: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ project, status, priority, assignee, q, label, limit, cursor }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          let assigneeId: string | null | undefined;
          if (assignee === "none") {
            assigneeId = null;
          } else if (assignee) {
            assigneeId = await resolveAssigneeId(workspaceId, assignee);
          }
          const page = await listIssuesPage(workspaceId, {
            status: status === "active" || status === "all" ? status : parseStatus(status),
            priority: parsePriority(priority),
            q,
            label,
            projectId: resolved.id,
            projectIds: allowedProjectIds ?? undefined,
            viewerId: viewerId ?? undefined,
            assigneeId,
            limit: limit !== undefined ? pageLimit(limit, 100) : undefined,
            cursor,
          });
          return ok({
            project: resolved.key,
            count: page.items.length,
            total: page.total,
            issues: page.items.map((issue) => ({
              ...issue,
              priorityLabel: PRIORITY_NAMES[issue.priority],
            })),
            nextCursor: page.nextCursor,
          });
        })
    );
  }

  if (enabled("create_project")) {
    server.registerTool(
      "create_project",
      {
        title: "Create project",
        description:
          "Create a project; its key becomes the prefix for task identifiers. Needs an all-projects server.",
        inputSchema: {
          name: z.string().describe("Short project name, e.g. Mobile app"),
          description: z.string().optional().describe("One-line summary shown under the title"),
        },
        annotations: createAnnotations,
      },
      async ({ name, description }) =>
        guard(async () => {
          assertCanCreateProject();
          const project = await createProject({
            workspaceId,
            name,
            description,
            createdBy: userId,
          });
          return ok({ ...project });
        })
    );
  }

  if (enabled("update_project")) {
    server.registerTool(
      "update_project",
      {
        title: "Update project",
        description: "Rename a project or change its description, color or icon.",
        inputSchema: {
          project: z.string().describe("Project key (e.g. CORE) or id"),
          name: z.string().optional().describe("New project name"),
          description: z.string().optional().describe("One-line summary"),
          color: z.string().optional().describe("Palette color, e.g. #8b5cf6"),
          icon: z.string().nullable().optional().describe("A single emoji, or null to clear it"),
        },
        annotations: updateAnnotations,
      },
      async ({ project, name, description, color, icon }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          if (name === undefined && description === undefined && color === undefined && icon === undefined) {
            throw new Error("Send at least one of name, description, color or icon.");
          }
          const updated = await updateProject(
            workspaceId,
            resolved.id,
            { name, description, color, icon },
            userId ?? undefined
          );
          return ok({ ...updated });
        })
    );
  }

  if (enabled("set_task_fields")) {
    server.registerTool(
      "set_task_fields",
      {
        title: "Set task fields",
        description:
          "Set custom task field values from a name/id-keyed object. Values are raw strings (checkbox \"1\"); null clears one.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          fields: z
            .record(z.string(), z.union([z.string(), z.null()]))
            .describe('Field name or id → value, e.g. {"Stage": "beta"}; null clears'),
        },
        annotations: updateAnnotations,
      },
      async ({ id, fields }) =>
        guard(async () => {
          await assertIssueWritable(id);
          const row = await findIssueRow(workspaceId, id);
          if (!row) throw new Error(`Issue "${id}" not found`);
          const values = await setTaskFieldValuesByName(
            workspaceId,
            row.id,
            fields,
            userId ?? undefined,
            actor
          );
          return ok({ id: row.id, identifier: row.identifier, fields: values });
        })
    );
  }

  if (enabled("add_dependency")) {
    server.registerTool(
      "add_dependency",
      {
        title: "Add dependency",
        description:
          "Make a task wait for another task. Refuses a self-link or a loop.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          blockedBy: z.string().describe("The task that must finish first, e.g. CORE-3"),
        },
        annotations: updateAnnotations,
      },
      async ({ id, blockedBy }) =>
        guard(async () => {
          await assertIssueWritable(id);
          await assertIssueAllowed(blockedBy);
          const detail = await addDependency(workspaceId, id, blockedBy, userId ?? undefined, actor);
          return ok({
            id: detail.issue.id,
            identifier: detail.issue.identifier,
            dependencies: detail.dependencies,
            blocked: detail.blocked,
          });
        })
    );
  }

  if (enabled("remove_dependency")) {
    server.registerTool(
      "remove_dependency",
      {
        title: "Remove dependency",
        description: "Remove a task that this task was waiting for.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          blockedBy: z.string().describe("The task to stop waiting for, e.g. CORE-3"),
        },
        annotations: updateAnnotations,
      },
      async ({ id, blockedBy }) =>
        guard(async () => {
          await assertIssueWritable(id);
          await assertIssueAllowed(blockedBy);
          const detail = await removeDependency(workspaceId, id, blockedBy, userId ?? undefined, actor);
          return ok({
            id: detail.issue.id,
            identifier: detail.issue.identifier,
            dependencies: detail.dependencies,
            blocked: detail.blocked,
          });
        })
    );
  }

  if (enabled("claim_issue")) {
    server.registerTool(
      "claim_issue",
      {
        title: "Claim issue",
        description:
          "Claim an approved, open task for the person behind the API key. A task waiting for review or already claimed is refused unless its previous lease expired.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          ttlMinutes: z
            .number()
            .optional()
            .describe("Optional lease duration in minutes; expires lazily so another worker can take over if this worker stalls."),
          agentName: z
            .string()
            .optional()
            .describe("Optional worker identity label; defaults to X-TaCos-Agent-Name or API key label."),
        },
        annotations: createAnnotations,
      },
      async ({ id, ttlMinutes, agentName }) =>
        guard(async () => {
          const person = requirePerson("claim_issue");
          await assertIssueWritable(id);
          return ok(
            await claimIssue(workspaceId, id, person, actor, {
              ttlMinutes,
              agentName: sanitizeAgentName(agentName) ?? effectiveAgentName,
            })
          );
        })
    );
  }

  if (enabled("release_issue")) {
    server.registerTool(
      "release_issue",
      {
        title: "Release issue",
        description: "Release a claim held by the person behind the API key.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
        },
        annotations: createAnnotations,
      },
      async ({ id }) =>
        guard(async () => {
          const person = requirePerson("release_issue");
          await assertIssueWritable(id);
          return ok(await releaseIssue(workspaceId, id, person, actor));
        })
    );
  }

  if (enabled("set_review_state")) {
    server.registerTool(
      "set_review_state",
      {
        title: "Set review state",
        description:
          "Approve or reject a task that waits for review, as the person behind the API key. Other tasks are refused.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          state: z.enum(["approved", "rejected"]).describe("Approve or reject the task"),
        },
        annotations: createAnnotations,
      },
      async ({ id, state }) =>
        guard(async () => {
          const person = requirePerson("set_review_state");
          await assertIssueWritable(id);
          return ok(
            await reviewIssue(
              workspaceId,
              id,
              person,
              state === "approved" ? "approve" : "reject",
              actor
            )
          );
        })
    );
  }

  if (enabled("report_blocker")) {
    server.registerTool(
      "report_blocker",
      {
        title: "Report blocker",
        description:
          "Report that a task is stuck. The assignees are notified; the report is attributed to the API key.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
          body: z.string().describe("What is blocking this task"),
        },
        annotations: createAnnotations,
      },
      async ({ id, body }) =>
        guard(async () => {
          const person = requirePerson("report_blocker");
          await assertIssueWritable(id);
          return ok(await reportBlocker(workspaceId, id, body, actor, { reportedById: person }));
        })
    );
  }

  if (enabled("restore_issue")) {
    server.registerTool(
      "restore_issue",
      {
        title: "Restore issue",
        description: "Restore a task from the Trash.",
        inputSchema: {
          id: z.string().describe("Issue id or identifier, e.g. CORE-7"),
        },
        annotations: createAnnotations,
      },
      async ({ id }) =>
        guard(async () => {
          const row = await findTrashedIssueRow(workspaceId, id);
          if (!row) throw new Error(`Issue "${id}" is not in the trash`);
          if (viewerId) await assertSeesIssue(workspaceId, row.id, viewerId);
          if (allowedProjectIds !== null && !allowedProjectIds.includes(row.projectId)) {
            const project = await getProject(workspaceId, row.projectId, viewerId ?? undefined);
            throw projectAllowedError(project?.key ?? row.projectId);
          }
          assertProjectNotPaused(workspaceId, row.projectId);
          touchPresence(row.projectId, row.id);
          return ok({ restored: await restoreIssue(workspaceId, row.id, actor) });
        })
    );
  }

  if (enabled("list_pages")) {
    server.registerTool(
      "list_pages",
      {
        title: "List pages",
        description:
          "List workspace documents (markdown pages), newest edit first, without their bodies. Filter by project, parent page or title text. Pass the previous nextCursor to read the next page.",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id"),
          parent: z.string().optional().describe("Parent page id; lists its direct children"),
          q: z.string().optional().describe("Filter by text in the page title"),
          limit: z.number().optional().describe("Max results (default 50, max 200)"),
          cursor: z.string().optional().describe("Opaque cursor from the previous call's nextCursor"),
        },
        outputSchema: z.looseObject({
          count: z.number(),
          total: z.number(),
          pages: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ project, parent, q, limit, cursor }) =>
        guard(async () => {
          const resolved = project ? await resolveProject(project) : undefined;
          const pages = await visiblePageSummaries({
            projectId: resolved?.id,
            parentId: parent,
            q,
          });
          const { page, nextCursor } = paginateListDesc(
            pages,
            pageLimit(limit),
            cursor,
            (item) => ({ k: item.updatedAt, id: item.id }),
            (a, b) => compareText(b.updatedAt, a.updatedAt) || compareText(a.id, b.id)
          );
          return ok({ count: page.length, total: pages.length, pages: page, nextCursor });
        })
    );
  }

  if (enabled("get_page")) {
    server.registerTool(
      "get_page",
      {
        title: "Get page",
        description: "Get one document's markdown body and metadata by page id.",
        inputSchema: {
          id: z.string().describe("Page id"),
        },
        outputSchema: z.looseObject({
          id: z.string(),
          title: z.string(),
          doc: z.string(),
          parentId: z.string().nullable(),
          projectId: z.string().nullable(),
          shared: z.boolean(),
          revision: z.number(),
          createdAt: z.string(),
          updatedAt: z.string(),
          author: itemSchema.nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ id }) =>
        guard(async () => ok(await pagePayload(await readablePage(id))))
    );
  }

  if (enabled("list_page_comments")) {
    server.registerTool(
      "list_page_comments",
      {
        title: "List page comments",
        description: "List a document's comments, oldest first, one page at a time.",
        inputSchema: {
          id: z.string().describe("Page id"),
          limit: z.number().optional().describe("Max results (default 50, max 200)"),
          cursor: z.string().optional().describe("Opaque cursor from the previous call's nextCursor"),
        },
        outputSchema: z.looseObject({
          comments: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ id, limit, cursor }) =>
        guard(async () => {
          const page = await readablePage(id);
          // A trusted stdio server has no person; the page author can always read it.
          const comments = await listPageComments(
            workspaceId,
            page.id,
            viewerId ?? page.createdBy
          );
          const result = paginateList(
            comments,
            pageLimit(limit),
            cursor,
            (comment) => ({ k: comment.createdAt, id: comment.id }),
            (a, b) => compareText(a.createdAt, b.createdAt) || compareText(a.id, b.id)
          );
          return ok({ comments: result.page, nextCursor: result.nextCursor });
        })
    );
  }

  if (enabled("create_page")) {
    server.registerTool(
      "create_page",
      {
        title: "Create page",
        description:
          "Create a private markdown document owned by the key's person, optionally inside a project or under a parent page. Sharing stays in the web UI.",
        inputSchema: {
          title: z.string().describe("Page title, e.g. Meeting notes"),
          doc: z.string().optional().describe("Markdown body"),
          project: z.string().optional().describe("Project key (e.g. CORE) or id"),
          parent: z.string().optional().describe("Parent page id; the page inherits its project"),
        },
        annotations: createAnnotations,
      },
      async ({ title, doc, project, parent }) =>
        guard(async () => {
          const person = requirePerson("create_page");
          const parentPage = parent ? await readablePage(parent) : undefined;
          const resolved = project ? await resolveProject(project) : undefined;
          const targetProjectId = resolved?.id ?? parentPage?.projectId ?? null;
          if (targetProjectId) {
            assertProjectNotPaused(workspaceId, targetProjectId);
            touchPresence(targetProjectId);
          }
          const page = await createPage(
            workspaceId,
            person,
            {
              title,
              doc,
              projectId: resolved?.id ?? null,
              parentId: parentPage?.id ?? null,
              shared: parentPage ? undefined : false,
            },
            { via: "mcp" }
          );
          return ok(await pagePayload(page));
        })
    );
  }

  if (enabled("update_page")) {
    server.registerTool(
      "update_page",
      {
        title: "Update page",
        description:
          "Change a document's title, markdown body or icon. Pass baseRevision from get_page to refuse a save someone else already replaced.",
        inputSchema: {
          id: z.string().describe("Page id"),
          title: z.string().optional(),
          doc: z.string().optional().describe("Full replacement markdown body"),
          icon: z.string().nullable().optional().describe("A single emoji, or null to clear it"),
          baseRevision: z
            .number()
            .optional()
            .describe("The revision this body edit started from; a stale value is refused"),
        },
        annotations: updateAnnotations,
      },
      async ({ id, title, doc, icon, baseRevision }) =>
        guard(async () => {
          const person = requirePerson("update_page");
          if (title === undefined && doc === undefined && icon === undefined) {
            throw new Error("Send at least one of title, doc or icon.");
          }
          const page = await readablePage(id);
          if (page.projectId) {
            assertProjectNotPaused(workspaceId, page.projectId);
            touchPresence(page.projectId);
          }
          const updated = await updatePage(
            workspaceId,
            page.id,
            person,
            { title, doc, icon, baseRevision },
            { via: "mcp" }
          );
          return ok(await pagePayload(updated));
        })
    );
  }

  if (enabled("edit_doc")) {
    server.registerTool(
      "edit_doc",
      {
        title: "Edit document passages",
        description:
          "Apply targeted find/replace edits to a document without rewriting the whole body. Read the page first with get_page. Each find must match exactly once; if any edit fails, nothing changes.",
        inputSchema: {
          id: z.string().describe("Page id from get_page"),
          edits: z
            .array(
              z.object({
                find: z.string().describe("Exact text to replace (must match exactly once)"),
                replace: z.string().describe("Replacement text (empty string deletes the passage)"),
              })
            )
            .optional()
            .describe("Ordered list of exact find/replace patches"),
          markdown: z
            .string()
            .optional()
            .describe("Optional complete replacement markdown body when not using edits"),
        },
        annotations: updateAnnotations,
      },
      async ({ id, edits, markdown }) =>
        guard(async () => {
          const person = requirePerson("edit_doc");
          const page = await readablePage(id);
          if (page.projectId) {
            assertProjectNotPaused(workspaceId, page.projectId);
            touchPresence(page.projectId);
          }
          if ((!edits || edits.length === 0) && typeof markdown === "string") {
            if (!markdown.trim()) throw new Error("The new document is empty.");
            const replaced = await updatePage(
              workspaceId,
              page.id,
              person,
              { doc: markdown, baseRevision: page.revision },
              { via: "mcp" }
            );
            return ok(await pagePayload(replaced));
          }
          if (!edits || edits.length === 0) {
            throw new Error("Pass non-empty edits or markdown.");
          }
          const nextDoc = applyDocEdits(page.doc, edits);
          const updated = await updatePage(
            workspaceId,
            page.id,
            person,
            { doc: nextDoc, baseRevision: page.revision },
            { via: "mcp" }
          );
          return ok({ ...(await pagePayload(updated)), appliedEdits: edits.length });
        })
    );
  }

  if (enabled("list_activity")) {
    server.registerTool(
      "list_activity",
      {
        title: "List workspace or project activity",
        description:
          "List recent chronological activity history (task edits, comments, document changes, project updates, board messages).",
        inputSchema: {
          project: z.string().optional().describe("Optional project key or id to scope activity to one project"),
          objectType: z.enum(["task", "document", "project"]).optional().describe("Optional object type filter"),
          kind: z.enum(["all", "people", "agents"]).optional().describe("Filter by human or agent actors (default all)"),
          scope: z.enum(["all", "mine", "following"]).optional().describe("Activity scope (default all)"),
          limit: z.number().optional().describe("Max events to return (default 25, max 50)"),
          cursor: z.string().optional().describe("Opaque cursor from nextCursor"),
        },
        outputSchema: z.looseObject({
          count: z.number(),
          items: z.array(itemSchema),
          nextCursor: z.string().nullable(),
        }),
        annotations: readAnnotations,
      },
      async ({ project, objectType, kind, scope, limit, cursor }) =>
        guard(async () => {
          const resolved = project ? await resolveProject(project) : undefined;
          if (resolved) touchPresence(resolved.id);
          const max = Math.min(50, Math.max(1, Math.trunc(limit ?? 25)));
          const { getDb } = await import("../src/db/client");
          const sqlite = getDb().$client;
          let effectiveViewer = viewerId;
          if (!effectiveViewer) {
            const owner = sqlite
              .prepare("SELECT created_by AS createdBy FROM workspaces WHERE id = ?")
              .get(workspaceId) as { createdBy: string | null } | undefined;
            effectiveViewer = owner?.createdBy ?? null;
          }
          if (!effectiveViewer) {
            return ok({ count: 0, items: [], nextCursor: null });
          }
          const page = await listWorkspaceActivity(workspaceId, effectiveViewer, {
            projectId: resolved?.id,
            objectType: objectType as ActivityObjectType | undefined,
            kind: kind as ActivityActorKind | undefined,
            scope: scope as ActivityScope | undefined,
            limit: max,
            cursor: cursor ?? null,
          });
          const filtered = page.items.filter((item) => {
            if (allowedProjectIds !== null) {
              if (item.projectId && !allowedProjectIds.includes(item.projectId)) return false;
              if (!item.projectId && item.objectType === "document" && item.objectId) {
                const row = sqlite
                  .prepare("SELECT shared, agent_readable AS agentReadable FROM pages WHERE id = ?")
                  .get(item.objectId) as { shared: number; agentReadable: number } | undefined;
                if (!row || !row.shared || row.agentReadable === 0) return false;
              } else if (!item.projectId) {
                return false;
              }
            }
            if (item.objectType === "document" && item.objectId) {
              const row = sqlite
                .prepare("SELECT agent_readable AS agentReadable FROM pages WHERE id = ?")
                .get(item.objectId) as { agentReadable: number } | undefined;
              if (row && row.agentReadable === 0) return false;
            }
            return true;
          });
          return ok({
            count: filtered.length,
            items: filtered.map((item) => ({
              id: item.id,
              type: item.type,
              objectType: item.objectType,
              objectId: item.objectId,
              identifier: item.identifier,
              title: item.title,
              projectName: item.projectName,
              actor: item.actor?.displayName ?? item.agentActor ?? "System",
              quote: item.quote,
              createdAt: item.createdAt,
            })),
            nextCursor: page.nextCursor,
          });
        })
    );
  }

  if (enabled("add_page_comment")) {
    server.registerTool(
      "add_page_comment",
      {
        title: "Add page comment",
        description:
          "Post a comment on a document, optionally replying to another comment. The page author and mentioned members are notified.",
        inputSchema: {
          id: z.string().describe("Page id"),
          body: z.string().describe("Comment text"),
          parentId: z.string().optional().describe("Comment id being replied to"),
        },
        annotations: createAnnotations,
      },
      async ({ id, body, parentId }) =>
        guard(async () => {
          const person = requirePerson("add_page_comment");
          const page = await readablePage(id);
          if (page.projectId) {
            assertProjectNotPaused(workspaceId, page.projectId);
            touchPresence(page.projectId);
          }
          const [comment] = await addPageComment(
            workspaceId,
            page.id,
            person,
            { body, parentId: parentId ?? null },
            { via: "mcp", incremental: true }
          );
          return ok({ pageId: page.id, comment });
        })
    );
  }

  if (enabled("get_project_brief")) {
    server.registerTool(
      "get_project_brief",
      {
        title: "Get project brief",
        description:
          "Read the compact 5-section panoramic Project Brief: Overview summary, pinned Message Board directives, task snapshot, active agents, and shared docs/artifacts.",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
        },
        outputSchema: z.looseObject({
          projectId: z.string(),
          projectKey: z.string(),
          projectName: z.string(),
          paused: z.boolean(),
          text: z.string(),
          counts: itemSchema,
          pinnedCount: z.number(),
          activeAgentCount: z.number(),
        }),
        annotations: readAnnotations,
      },
      async ({ project }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          touchPresence(resolved.id);
          const brief = await buildProjectBrief({
            workspaceId,
            projectId: resolved.id,
            viewerId: viewerId ?? null,
          });
          if (!brief) throw new Error(`Project "${resolved.key}" not found`);
          return ok(brief as unknown as Record<string, unknown>);
        })
    );
  }

  if (enabled("get_overview")) {
    server.registerTool(
      "get_overview",
      {
        title: "Get project overview",
        description: "Read a project's Overview markdown document, description, properties, and Latest update.",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
        },
        outputSchema: z.looseObject({
          projectId: z.string(),
          key: z.string(),
          name: z.string(),
          description: z.string(),
          doc: z.string(),
          properties: itemSchema.nullable(),
          latestUpdate: itemSchema.nullable(),
          updateCount: z.number(),
        }),
        annotations: readAnnotations,
      },
      async ({ project }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          touchPresence(resolved.id);
          const full = await getProject(workspaceId, resolved.id, viewerId ?? undefined);
          const details = viewerId
            ? await readProjectOverviewDetails(workspaceId, resolved.id, viewerId)
            : null;
          const latest = details?.latest ?? (viewerId ? null : listProjectOverviewUpdatesUnfiltered(resolved.id, 1)[0] ?? null);
          const updateCount = viewerId ? (details ? countProjectOverviewUpdates(resolved.id) : 0) : countProjectOverviewUpdates(resolved.id);
          return ok({
            projectId: resolved.id,
            key: resolved.key,
            name: resolved.name,
            description: resolved.description,
            doc: full?.doc ?? "",
            properties: details?.properties ?? null,
            latestUpdate: latest
              ? {
                  id: latest.id,
                  health: latest.health,
                  healthLabel: PROJECT_HEALTH[latest.health] ?? latest.health,
                  author: latest.name,
                  createdAt: latest.createdAt,
                  body: latest.body,
                }
              : null,
            updateCount,
          });
        })
    );
  }

  if (enabled("list_project_updates")) {
    server.registerTool(
      "list_project_updates",
      {
        title: "List project updates",
        description:
          'List a project\'s status updates ("Latest update" / "最新进展" history), newest first, with health, author, timestamp, and markdown body.',
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          limit: z.number().optional().describe("Max updates to return (default 20, max 100)"),
        },
        outputSchema: z.looseObject({
          project: z.string(),
          total: z.number(),
          count: z.number(),
          updates: z.array(itemSchema),
        }),
        annotations: readAnnotations,
      },
      async ({ project, limit }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          touchPresence(resolved.id);
          const max = Math.min(100, Math.max(1, Math.trunc(limit ?? 20)));
          const allUpdates = viewerId
            ? await listProjectOverviewUpdates(workspaceId, resolved.id, viewerId)
            : listProjectOverviewUpdatesUnfiltered(resolved.id, 200);
          const shown = allUpdates.slice(0, max);
          return ok({
            project: resolved.key,
            total: allUpdates.length,
            count: shown.length,
            updates: shown.map((upd) => ({
              id: upd.id,
              health: upd.health,
              healthLabel: PROJECT_HEALTH[upd.health] ?? upd.health,
              author: upd.name,
              createdAt: upd.createdAt,
              body: upd.body,
            })),
          });
        })
    );
  }

  if (enabled("post_project_update")) {
    server.registerTool(
      "post_project_update",
      {
        title: "Post project update",
        description: 'Publish a new project status update ("Latest update") with health status and markdown body.',
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          health: z.enum(["on_track", "at_risk", "off_track"]).describe("Project health status"),
          body: z.string().describe("Markdown body of the status update (1 to 12,000 characters)"),
        },
        annotations: createAnnotations,
      },
      async ({ project, health, body }) =>
        guard(async () => {
          const person = requirePerson("post_project_update");
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          const created = await publishProjectOverviewUpdate(workspaceId, resolved.id, person, health, body);
          return ok({
            project: resolved.key,
            id: created.id,
            health: created.health,
            healthLabel: PROJECT_HEALTH[created.health],
            createdAt: created.createdAt,
            body: created.body,
          });
        })
    );
  }

  if (enabled("search_workspace")) {
    server.registerTool(
      "search_workspace",
      {
        title: "Search workspace",
        description: "Search tasks, documents, and comments visible to this key in the workspace.",
        inputSchema: {
          query: z.string().describe("Search keywords"),
          limit: z.number().optional().describe("Max results (default 40, max 100)"),
        },
        outputSchema: z.looseObject({
          count: z.number(),
          results: z.array(itemSchema),
        }),
        annotations: readAnnotations,
      },
      async ({ query, limit }) =>
        guard(async () => {
          const hits = await searchWorkspace(workspaceId, viewerId ?? "", query);
          const max = Math.min(100, Math.max(1, Math.trunc(limit ?? 40)));
          const filtered = [];
          const { getDb } = await import("../src/db/client");
          const sqlite = getDb().$client;
          for (const hit of hits) {
            if (allowedProjectIds !== null && (hit.kind === "task" || hit.kind === "task_comment")) {
              const row = await findIssueRow(workspaceId, hit.openId);
              if (!row || !allowedProjectIds.includes(row.projectId)) continue;
            }
            if (hit.kind === "doc" || hit.kind === "doc_comment") {
              const page = viewerId
                ? await getPage(workspaceId, hit.openId, viewerId)
                : await getPageUnfiltered(workspaceId, hit.openId);
              if (!page || !page.agentReadable) continue;
              if (allowedProjectIds !== null) {
                if (page.projectId && !allowedProjectIds.includes(page.projectId)) continue;
                if (!page.projectId && !page.shared) continue;
              }
            }
            if (
              allowedProjectIds !== null &&
              (hit.kind === "project" || hit.kind === "project_update" || hit.kind === "board_message")
            ) {
              if (!allowedProjectIds.includes(hit.openId)) continue;
            }
            if (allowedProjectIds !== null && hit.kind === "agent_thread") {
              const tr = sqlite
                .prepare("SELECT visibility, project_id AS projectId FROM agent_threads WHERE id = ? AND workspace_id = ?")
                .get(hit.openId, workspaceId) as { visibility: string; projectId: string } | undefined;
              if (!tr || tr.visibility !== "shared" || !tr.projectId || !allowedProjectIds.includes(tr.projectId)) continue;
            }
            if (allowedProjectIds !== null && hit.kind === "attachment") {
              const att = sqlite
                .prepare("SELECT page_id AS pageId FROM attachments WHERE id = ? AND workspace_id = ?")
                .get(hit.openId, workspaceId) as { pageId: string } | undefined;
              if (!att) continue;
              if (att.pageId.startsWith("thread:")) {
                const tr = sqlite
                  .prepare("SELECT visibility, project_id AS projectId FROM agent_threads WHERE id = ? AND workspace_id = ?")
                  .get(att.pageId.slice("thread:".length), workspaceId) as { visibility: string; projectId: string } | undefined;
                if (!tr || tr.visibility !== "shared" || !tr.projectId || !allowedProjectIds.includes(tr.projectId)) continue;
              } else if (att.pageId.startsWith("board:")) {
                if (!allowedProjectIds.includes(att.pageId.slice("board:".length))) continue;
              } else {
                const page = viewerId
                  ? await getPage(workspaceId, att.pageId, viewerId)
                  : await getPageUnfiltered(workspaceId, att.pageId);
                if (!page) continue;
                if (page.projectId && !allowedProjectIds.includes(page.projectId)) continue;
                if (!page.projectId && !page.shared) continue;
              }
            }
            if (allowedProjectIds !== null && hit.kind === "automation") continue;
            filtered.push(hit);
            if (filtered.length >= max) break;
          }
          return ok({ count: filtered.length, results: filtered });
        })
    );
  }

  if (enabled("list_board_messages")) {
    server.registerTool(
      "list_board_messages",
      {
        title: "List board messages",
        description: "List pinned directives, main stream messages, and thread replies on a project's Message Board.",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          limit: z.number().optional().describe("Max recent main messages (default 40, max 100)"),
        },
        outputSchema: z.looseObject({
          project: z.string(),
          pinned: z.array(itemSchema),
          messages: z.array(itemSchema),
          repliesByParent: z.record(z.string(), z.array(itemSchema)),
        }),
        annotations: readAnnotations,
      },
      async ({ project, limit }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          touchPresence(resolved.id);
          const board = await listBoardMessages(workspaceId, resolved.id, viewerId ?? null);
          const max = Math.min(100, Math.max(1, Math.trunc(limit ?? 40)));
          return ok({
            project: resolved.key,
            pinned: board.pinned,
            messages: board.messages.slice(-max),
            repliesByParent: board.repliesByParent,
          });
        })
    );
  }

  if (enabled("post_board_message")) {
    server.registerTool(
      "post_board_message",
      {
        title: "Post board message",
        description:
          "Post a message or thread reply on a project's Message Board. Use kind='directive' (auto-pinned human/team rule), 'help' (open relay/assistance request), 'handoff' (batch completion/handover), or 'note' (default).",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          body: z.string().describe("Markdown message text"),
          kind: z.enum(["note", "directive", "help", "handoff"]).optional().describe("Message kind: note (default), directive (auto-pinned), help (open relay request), handoff"),
          parentId: z.string().optional().describe("Optional root message id to reply in its thread"),
          alsoToMain: z.boolean().optional().describe("When replying in a thread, also echo in main board stream"),
          pin: z.boolean().optional().describe("Pin this message to the top of the board"),
        },
        annotations: createAnnotations,
      },
      async ({ project, body, kind, parentId, alsoToMain, pin }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          const posted = await postBoardMessage({
            workspaceId,
            projectId: resolved.id,
            body,
            kind,
            parentId: parentId ?? null,
            alsoToMain: Boolean(alsoToMain),
            pin,
            authorId: userId ?? null,
            agentLabel: effectiveAgentName,
          });
          return ok(posted as unknown as Record<string, unknown>);
        })
    );
  }

  if (enabled("pin_board_message")) {
    server.registerTool(
      "pin_board_message",
      {
        title: "Pin board message",
        description: "Pin/unpin or resolve/reopen a message on a project's Message Board.",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          messageId: z.string().describe("Board message id"),
          pinned: z.boolean().optional().describe("true to pin, false to unpin; omit when only changing resolved"),
          resolved: z.boolean().optional().describe("true to mark a directive or help request resolved, false to reopen"),
        },
        annotations: updateAnnotations,
      },
      async ({ project, messageId, pinned, resolved: nextResolved }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          let board;
          if (nextResolved !== undefined) {
            board = await toggleResolveBoardMessage(
              workspaceId,
              resolved.id,
              messageId,
              effectiveAgentName,
              nextResolved,
              viewerId ?? null
            );
          }
          if (pinned !== undefined || nextResolved === undefined) {
            board = await togglePinBoardMessage(
              workspaceId,
              resolved.id,
              messageId,
              userId ?? effectiveAgentName,
              pinned
            );
          }
          return ok({ project: resolved.key, pinnedCount: board?.pinned.length ?? 0, messageId });
        })
    );
  }

  if (enabled("react_board_message")) {
    server.registerTool(
      "react_board_message",
      {
        title: "React to board message",
        description: "Toggle an emoji reaction on a Message Board message (e.g. ✅, 👀, 👍, 🚀).",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          messageId: z.string().describe("Board message id"),
          emoji: z.string().describe("Emoji character"),
        },
        annotations: updateAnnotations,
      },
      async ({ project, messageId, emoji }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          await toggleBoardMessageReaction({
            workspaceId,
            projectId: resolved.id,
            messageId,
            emoji,
            userId: userId ?? null,
            agentLabel: effectiveAgentName,
          });
          return ok({ project: resolved.key, messageId, emoji, actor: effectiveAgentName });
        })
    );
  }

  if (enabled("react_comment")) {
    server.registerTool(
      "react_comment",
      {
        title: "React to comment",
        description: "Toggle an emoji reaction on a task, document, or project overview comment.",
        inputSchema: {
          targetType: z.enum(["issue", "doc", "overview"]).describe("Kind of comment"),
          commentId: z.string().describe("Comment id"),
          emoji: z.string().describe("Emoji character"),
          taskId: z.string().optional().describe("Required when targetType is issue"),
          pageId: z.string().optional().describe("Required when targetType is doc"),
          project: z.string().optional().describe("Project key or id when targetType is overview"),
        },
        annotations: updateAnnotations,
      },
      async ({ targetType, commentId, emoji, taskId, pageId, project }) =>
        guard(async () => {
          const person = requirePerson("react_comment");
          if (targetType === "issue") {
            if (!taskId) throw new Error("taskId is required when targetType is issue");
            await assertIssueWritable(taskId);
            await toggleCommentReaction(workspaceId, taskId, commentId, emoji, person, {
              actorLabel: effectiveAgentName,
            });
            return ok({ targetType, commentId, emoji, actor: effectiveAgentName });
          }
          if (targetType === "doc") {
            if (!pageId) throw new Error("pageId is required when targetType is doc");
            const page = await readablePage(pageId);
            if (page.projectId) {
              assertProjectNotPaused(workspaceId, page.projectId);
              touchPresence(page.projectId);
            }
            await togglePageCommentReaction(workspaceId, page.id, person, commentId, emoji, {
              isAgent: true,
              actorName: effectiveAgentName,
            });
            return ok({ targetType, commentId, emoji, actor: effectiveAgentName });
          }
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          await toggleOverviewCommentReaction(workspaceId, resolved.id, person, commentId, emoji, {
            isAgent: true,
            actorName: effectiveAgentName,
          });
          return ok({ targetType, commentId, emoji, actor: effectiveAgentName });
        })
    );
  }

  if (enabled("list_artifacts")) {
    server.registerTool(
      "list_artifacts",
      {
        title: "List artifacts",
        description: "List deliverables/artifacts published to a project's Resources.",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
        },
        outputSchema: z.looseObject({
          project: z.string(),
          count: z.number(),
          artifacts: z.array(itemSchema),
        }),
        annotations: readAnnotations,
      },
      async ({ project }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          touchPresence(resolved.id);
          const list = listProjectArtifacts(workspaceId, resolved.id);
          return ok({ project: resolved.key, count: list.length, artifacts: list });
        })
    );
  }

  if (enabled("fetch_artifact")) {
    server.registerTool(
      "fetch_artifact",
      {
        title: "Fetch artifact",
        description: "Fetch metadata, local path / presigned URL, and text preview (<= 64 KB) for an artifact.",
        inputSchema: {
          id: z.string().describe("Artifact id"),
          includeText: z.boolean().optional().describe("Include UTF-8 text preview when <= 64 KB (default true)"),
        },
        outputSchema: z.looseObject({
          id: z.string(),
          projectId: z.string(),
          name: z.string(),
          mime: z.string(),
          sizeBytes: z.number(),
          sha256: z.string(),
          downloadUrl: z.string(),
        }),
        annotations: readAnnotations,
      },
      async ({ id, includeText }) =>
        guard(async () => {
          const artifact = await fetchArtifact({
            workspaceId,
            artifactId: id,
            viewerId: viewerId ?? null,
            includeText: includeText !== false,
          });
          if (allowedProjectIds !== null && !allowedProjectIds.includes(artifact.projectId)) {
            const p = await getProject(workspaceId, artifact.projectId, viewerId ?? undefined);
            throw projectAllowedError(p?.key ?? artifact.projectId);
          }
          touchPresence(artifact.projectId);
          return ok(artifact as unknown as Record<string, unknown>);
        })
    );
  }

  if (enabled("publish_artifact")) {
    server.registerTool(
      "publish_artifact",
      {
        title: "Publish artifact",
        description: "Publish a deliverable file or text artifact into a project's Resources with SHA256 deduplication.",
        inputSchema: {
          project: z.string().optional().describe("Project key (e.g. CORE) or id; defaults to the first available project"),
          name: z.string().describe("File name, e.g. results.csv"),
          mime: z.string().optional().describe("MIME type"),
          contentText: z.string().optional().describe("Inline UTF-8 text content"),
          contentBase64: z.string().optional().describe("Inline base64-encoded binary content (up to 16 MB)"),
          localPath: z.string().optional().describe("Local mode only: absolute path on disk to register zero-copy"),
          issueId: z.string().optional().describe("Optional related task id or identifier"),
          boardMessageId: z.string().optional().describe("Optional related board message id"),
        },
        annotations: createAnnotations,
      },
      async ({ project, name, mime, contentText, contentBase64, localPath, issueId, boardMessageId }) =>
        guard(async () => {
          const resolved = await resolveProject(project);
          assertProjectNotPaused(workspaceId, resolved.id);
          touchPresence(resolved.id);
          let resolvedIssueId: string | null = null;
          if (issueId) {
            await assertIssueAllowed(issueId);
            const row = await findIssueRow(workspaceId, issueId);
            resolvedIssueId = row?.id ?? null;
          }
          if (boardMessageId) {
            const { getDb } = await import("../src/db/client");
            const boardRow = getDb().$client
              .prepare("SELECT 1 FROM project_board_messages WHERE id = ? AND workspace_id = ? AND project_id = ?")
              .get(boardMessageId, workspaceId, resolved.id);
            if (!boardRow) throw new Error("Board message not found in this project");
          }
          const created = await publishArtifact({
            workspaceId,
            projectId: resolved.id,
            name,
            mime,
            contentText,
            contentBase64,
            localPath,
            issueId: resolvedIssueId,
            boardMessageId: boardMessageId ?? null,
            createdBy: userId ?? null,
            agentLabel: effectiveAgentName,
          });
          return ok(created as unknown as Record<string, unknown>);
        })
    );
  }

  server.registerResource(
    "project-brief",
    new ResourceTemplate("tacos://projects/{key}/brief", {
      list: async () => {
        const projects = await listProjects(workspaceId, viewerId ?? undefined);
        const allowed =
          allowedProjectIds === null
            ? projects
            : projects.filter((entry) => allowedProjectIds.includes(entry.id));
        return {
          resources: allowed.map((p) => ({
            uri: `tacos://projects/${p.key}/brief`,
            name: `${p.name} (${p.key}) Brief`,
            description: `Compact 5-section situational brief for ${p.name}`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Project Brief",
      description: "Compact 5-section situational brief for a TaCos project",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const key = Array.isArray(variables.key) ? variables.key[0] : String(variables.key ?? "");
      const resolved = await resolveProject(key);
      touchPresence(resolved.id);
      const brief = await buildProjectBrief({
        workspaceId,
        projectId: resolved.id,
        viewerId: viewerId ?? null,
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: brief?.text ?? `# Project Brief: ${resolved.name} (${resolved.key})`,
          },
        ],
      };
    }
  );

  return server;
}
