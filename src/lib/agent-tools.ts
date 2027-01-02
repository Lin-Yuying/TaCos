import { getDb } from "@/db/client";
import {
  addComment,
  addDependency,
  claimIssue,
  createIssue,
  createLabel,
  createProject,
  deleteIssue,
  findTrashedIssueRow,
  getIssueDetail,
  getOverviewAccess,
  getProject,
  listIssuesPage,
  listLabels,
  listMembers,
  listNotifications,
  listOverviewComments,
  listProjects,
  normalizePriority,
  normalizeStatus,
  releaseIssue,
  removeDependency,
  reportBlocker,
  resolveAssigneeIds,
  restoreIssue,
  TacosError,
  toggleCommentReaction,
  toggleOverviewCommentReaction,
  updateIssue,
  updateProject,
  type Priority,
  type Status,
} from "./issues";
import { listUserWorkspaces, type UserWorkspace } from "./auth";
import { listWorkspaceActivity, type ActivityActorKind, type ActivityObjectType, type ActivityScope } from "./activity";
import { applyDocEdits } from "./doc-edits";
import { searchWorkspace } from "./search";
import { listFieldValues, listTaskFields, setTaskFieldValuesByName } from "./task-fields";
import { createPage, getPage, listPages, recordPageRead, undoAgentEdit, updatePage } from "./pages";
import { personalAgentLabel } from "./org/personal-agents";
import { addPageComment, listPageComments, togglePageCommentReaction } from "./page-comments";
import { PRIORITY_NAMES, STATUS_META } from "./constants";
import { buildProjectBrief } from "./project-brief";
import { createMilestone, listProjectMilestones, updateMilestone } from "./planning/milestones";
import { listProjectNotes, recordProjectNote } from "./org/project-notes";
import { listPeerThreads, sendPeerAgentMessage } from "./org/peer-messaging";
import { PROJECT_HEALTH, PROJECT_PHASES, PROJECT_URGENCIES, type ProjectHealth } from "./project-overview-details";
import {
  countProjectOverviewUpdates,
  listProjectOverviewUpdates,
  patchProjectOverview,
  publishProjectOverviewUpdate,
  readProjectOverviewDetails,
} from "./project-overview-store";
import {
  listBoardMessages,
  postBoardMessage,
  toggleBoardMessageReaction,
  togglePinBoardMessage,
  toggleResolveBoardMessage,
} from "./project-board";
import { assertProjectNotPaused } from "./project-pause-guard";
import { fetchArtifact, listProjectArtifacts, publishArtifact } from "./artifacts";
import {
  addMemory,
  assertOwnAgentCall,
  deleteMemory,
  listMemories,
  updateMemory,
  type CommitmentStatus,
  type MemoryKind,
} from "@/lib/org/memories";
import { invalidateLocalSkillsCache, listLocalSkills } from "./cli-agents";
import {
  listPinnedLocalSkills,
  setLocalSkillPinned,
  upsertWorkspaceSkill,
  type SkillFile,
} from "./org/skills";
import { runSkillOpOnRunner, runnerViewFor } from "./runner/hub";
import { isServerMode } from "./server-mode";
import {
  installExternalSkillToLocal,
  safeLocalSkillSlug,
  shortenHomePath,
  writeLocalSkillFolder,
} from "./skill-files";
import { ensurePersonalAgent } from "./workspace-agents";

// Tools the Agent can call through the TaCos MCP bridge. Delete tools always wait for
// a card, even when approval is Full (H-P3-19). Each call is scoped to the project the
// conversation is bound to.

export type AgentToolContext = {
  workspaceId: string;
  projectId: string;
  projectKey: string;
  userId: string;
  // conversation that runs the tool; stored as the source chat of new tasks
  threadId?: string;
  readOnly?: boolean;
  allowCrossWorkspace?: boolean;
  allowedProjectIds?: string[] | null;
  allowPrivateDocs?: boolean;
  agentId?: string | null;
};

export type AgentToolSpec = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  // Reads are cheap and harmless; writes show up in TaCos and need the permission card.
  write: boolean;
  // Delete tools always wait for a card, even when approval is Full (H-P3-19).
  delete?: boolean;
  // Personal memory (decision 16): stays in this conversation's workspace, names no target,
  // and adding or changing a memory needs no card. Forgetting one is a delete and asks.
  memory?: boolean;
  // Plan item 11: a suggestion to the person's Inbox; only a proactive run may make one.
  suggest?: boolean;
};

const MEMORY_KIND_HELP = "preference (how the person likes things done), fact (about the person's work), commitment (something the person promised)";

const PRIORITY_LIST = Object.values(PRIORITY_NAMES).join(", ");
const STATUS_HELP = (Object.keys(STATUS_META) as Status[])
  .map((status) => `${STATUS_META[status].label} (${status})`)
  .join(", ");

const READ_WORKSPACE = {
  type: "string",
  description: "Key or name of another workspace you joined. Leave it out for this conversation's workspace.",
};
const READ_PROJECT = { type: "string", description: "Key or name of a project in that workspace" };

/** Every tool result goes back into the model's context, so each one is capped. */
export const MAX_TOOL_RESULT = 24_000;
/** Long text (documents, Overviews) is read in pages of this many characters. */
export const TEXT_PAGE = 16_000;
const TEXT_OFFSET = { type: "number", description: "Character offset to start from (nextOffset of the previous call)" };
const TASK_COMMENT_LIMIT = 30;
const MEMORY_LIST_LIMIT = 100;
const LIST_DESCRIPTION_CHARS = 300;

const TOOLS: AgentToolSpec[] = [
  {
    name: "list_workspaces",
    description: "List the workspaces this person has joined. Only these can be read or written.",
    write: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    description: "List the projects of a workspace that this person can see.",
    write: false,
    inputSchema: { type: "object", properties: { workspace: READ_WORKSPACE } },
  },
  {
    name: "search_workspace",
    description:
      "Search documents, tasks and comments this person can see, in this workspace, another joined workspace, or all of them.",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find" },
        workspace: {
          type: "string",
          description: 'Key or name of a joined workspace, or "all". Leave it out for this conversation\'s workspace.',
        },
      },
      required: ["query"],
    },
  },
  {
    name: "list_tasks",
    description: `List tasks in this project, or in a project or workspace you name. Statuses: ${STATUS_HELP}.`,
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: 'todo, in_progress, done, canceled, "active", "open" (approved and unclaimed) or "all"',
        },
        q: { type: "string", description: "Free-text search across title, description and identifier" },
        limit: { type: "number", description: "Max results (default 30, max 100)" },
        cursor: { type: "string", description: "nextCursor from the previous call, to read the next page" },
        workspace: READ_WORKSPACE,
        project: READ_PROJECT,
      },
    },
  },
  {
    name: "get_task",
    description: `Read one task by identifier (e.g. TEST-12) or id, including its custom fields and its latest ${TASK_COMMENT_LIMIT} comments.`,
    write: false,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Task identifier or id" }, workspace: READ_WORKSPACE },
      required: ["id"],
    },
  },
  {
    name: "get_overview",
    description: `Read a project's Overview document (markdown), description, properties (status, priority, target date), Latest update ("最新进展"), and milestones. Defaults to this project. Up to ${TEXT_PAGE.toLocaleString("en-US")} characters per call; when nextOffset is set, call again with that offset.`,
    write: false,
    inputSchema: { type: "object", properties: { offset: TEXT_OFFSET, workspace: READ_WORKSPACE, project: READ_PROJECT } },
  },
  {
    name: "list_project_updates",
    description:
      'List a project\'s status updates ("Latest update" / "最新进展" history), newest first, with health (On track / At risk / Off track), author, timestamp and full markdown body.',
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        workspace: READ_WORKSPACE,
        project: READ_PROJECT,
        limit: { type: "number", description: "Max updates to return (default 10, max 50)" },
      },
    },
  },
  {
    name: "post_project_update",
    description:
      'Post a new project status update ("Latest update" / "最新进展") with health status and markdown summary.',
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        health: {
          type: "string",
          enum: ["on_track", "at_risk", "off_track"],
          description: 'Project health: "on_track" (On track), "at_risk" (At risk), or "off_track" (Off track)',
        },
        body: { type: "string", description: "Markdown body of the update (1 to 12,000 characters)" },
      },
      required: ["health", "body"],
    },
  },
  {
    name: "list_overview_comments",
    description: "Read comments posted on a project's Overview document.",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        workspace: READ_WORKSPACE,
        project: READ_PROJECT,
        limit: { type: "number", description: "Max recent comments to return (default 30, max 100)" },
      },
    },
  },
  {
    name: "list_docs",
    description: "List documents in the workspace library that this person can see, optionally filtered by project or title keyword.",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        workspace: READ_WORKSPACE,
        project: READ_PROJECT,
        q: { type: "string", description: "Optional substring match on document title" },
        limit: { type: "number", description: "Max documents to return (default 40, max 100)" },
      },
    },
  },
  {
    name: "create_tasks",
    description: "Create one or more tasks in this project: one call for all of them.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          description: "Tasks to create, in order (1 to 20)",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Short, imperative title" },
              description: { type: "string", description: "Markdown body; context, acceptance criteria or steps" },
              status: { type: "string", description: STATUS_HELP },
              priority: { type: "string", description: PRIORITY_LIST },
              dueDate: { type: "string", description: "YYYY-MM-DD" },
              estimate: { type: "number", description: "Numeric planning estimate; omit for unsized" },
              assignees: {
                type: "array",
                items: { type: "string" },
                description: "Usernames of workspace members to assign",
              },
              labels: {
                type: "array",
                items: { type: "string" },
                description: "Label names; new ones are created",
              },
              parent: {
                type: "string",
                description: "Identifier of the parent task. The subtask stays in that task's project.",
              },
              dedupKey: {
                type: "string",
                description:
                  "Optional idempotency key; creating again with the same key merges labels into the existing open task instead of duplicating.",
              },
            },
            required: ["title"],
          },
        },
      },
      required: ["tasks"],
    },
  },
  {
    name: "update_tasks",
    description: "Change one or more tasks in this project (title, description, status, priority, due date, estimate, parent, assignees): one call for all of them.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        updates: {
          type: "array",
          description: "Patches to apply, in order (1 to 20)",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Task identifier or id" },
              title: { type: "string" },
              description: { type: "string", description: "Full replacement markdown" },
              status: { type: "string", description: STATUS_HELP },
              priority: { type: "string", description: PRIORITY_LIST },
              dueDate: { type: "string", description: "YYYY-MM-DD, empty string clears it" },
              estimate: { type: "number", description: "Numeric planning estimate; null clears it" },
              parent: {
                type: "string",
                description: "Identifier of the parent task. Empty string detaches this task.",
              },
              assignees: {
                type: "array",
                items: { type: "string" },
                description: "Replace assignees with these member usernames (empty array clears assignees)",
              },
            },
            required: ["id"],
          },
        },
      },
      required: ["updates"],
    },
  },
  {
    name: "add_dependency",
    description: "Mark a task as blocked by another task (task cannot finish until blockedBy completes).",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Blocked task identifier or id" },
        blockedBy: { type: "string", description: "Prerequisite task identifier or id" },
      },
      required: ["id", "blockedBy"],
    },
  },
  {
    name: "remove_dependency",
    description: "Remove a blocking dependency between two tasks.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task identifier or id" },
        blockedBy: { type: "string", description: "Prerequisite task identifier or id to remove" },
      },
      required: ["id", "blockedBy"],
    },
  },
  {
    name: "list_members",
    description: "List workspace members (usernames, display names, roles) and shared agents available in this workspace.",
    write: false,
    inputSchema: {
      type: "object",
      properties: { workspace: READ_WORKSPACE },
    },
  },
  {
    name: "list_skills",
    description:
      "List reusable skills available to you: both workspace team skills and local machine skills (~/.agents/skills, ~/.claude/skills, ~/.codex/skills).",
    write: false,
    inputSchema: {
      type: "object",
      properties: { workspace: READ_WORKSPACE },
    },
  },
  {
    name: "save_skill",
    description:
      "Create or update a reusable Agent skill (SKILL.md + optional supporting files) from this conversation. Save to 'local' (~/.agents/skills/<slug>/, default), 'team' (workspace library), or 'both'.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Skill display name (Chinese or English, max 80 chars)" },
        slug: { type: "string", description: "Optional lowercase ASCII slug (auto-derived if omitted)" },
        description: {
          type: "string",
          description: "One-line trigger description explaining when Agents should use this skill (max 300 chars)",
        },
        body: {
          type: "string",
          description: "Markdown instructions body for SKILL.md (frontmatter is generated automatically)",
        },
        files: {
          type: "array",
          description: "Optional additional relative text files inside the skill folder (e.g. references/guide.md)",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Relative file path inside skill folder" },
              body: { type: "string", description: "File text content" },
            },
            required: ["path", "body"],
          },
        },
        target: {
          type: "string",
          enum: ["local", "team", "both"],
          description: "Where to save: 'local' (user's computer, default), 'team' (workspace library), or 'both'",
        },
        pin: {
          type: "boolean",
          description: "Optional: pin this skill as always-on for My agent (default false; always invocable via @skill)",
        },
      },
      required: ["name", "description", "body"],
    },
  },
  {
    name: "install_skill",
    description:
      "Download and install an external Agent skill from an https:// SKILL.md URL or GitHub reference (owner/repo, owner/repo@skill, or GitHub URL) into ~/.agents/skills/<slug>/, optionally also sharing it to the workspace team library.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description: "HTTPS URL to SKILL.md or GitHub shorthand like owner/repo or owner/repo@skill-name",
        },
        name: { type: "string", description: "Optional custom display name override" },
        shareToTeam: {
          type: "boolean",
          description: "Optional: also publish the installed skill to the workspace Team Skills library (default false)",
        },
        pin: {
          type: "boolean",
          description: "Optional: pin the installed skill as always-on for My agent (default false)",
        },
      },
      required: ["source"],
    },
  },
  {
    name: "list_inbox",
    description: "Read this person's recent Inbox notifications (mentions, assignments, review requests). Personal agent only.",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max notifications (default 20, max 50)" },
        unreadOnly: { type: "boolean", description: "Only return unread notifications" },
      },
    },
  },
  {
    name: "upsert_milestone",
    description: "Create a new project milestone or update an existing one by id or exact name.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Optional existing milestone id to update" },
        name: { type: "string", description: "Milestone name" },
        targetDate: { type: "string", description: "Optional target date (YYYY-MM-DD)" },
        description: { type: "string", description: "Optional milestone description" },
      },
      required: ["name"],
    },
  },
  {
    name: "record_project_note",
    description: "Record an excluded path (dead end not worth repeating) or a key project decision into the project's shared memory.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["excluded", "decision"],
          description: '"excluded" (dead end / ruled-out path) or "decision" (settled project rule)',
        },
        title: { type: "string", description: "Short clear summary" },
        reason: { type: "string", description: "Evidence or reason so later rounds do not retry it" },
        sourceTask: { type: "string", description: "Optional related task identifier, e.g. STAR-4" },
      },
      required: ["title"],
    },
  },
  {
    name: "list_project_notes",
    description: "List excluded paths and key decisions recorded for this project.",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        workspace: READ_WORKSPACE,
        project: READ_PROJECT,
        limit: { type: "number", description: "Max notes to return (default 25)" },
      },
    },
  },
  {
    name: "list_peer_threads",
    description: "List public-to-public conversations between your personal agent and teammates' personal agents.",
    write: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "send_peer_message",
    description:
      "Send a public-to-public work message to a teammate's personal agent (creates or reuses a thread both owners can watch and join). Never include private personal memories.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Teammate's username or display name" },
        body: { type: "string", description: "Clear, work-only message to send" },
      },
      required: ["to", "body"],
    },
  },
  {
    name: "add_comment",
    description: "Comment on a task in this project.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task identifier or id" },
        body: { type: "string", description: "Markdown comment" },
      },
      required: ["id", "body"],
    },
  },
  {
    name: "claim_task",
    description:
      "Claim an approved, open task for the current user so they push it forward. A task that waits for review cannot be claimed.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task identifier or id" },
        ttlMinutes: {
          type: "number",
          description: "Optional claim lease in minutes; expires lazily if the worker stalls.",
        },
        agentName: {
          type: "string",
          description: "Optional worker identity label recorded on the claim.",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "release_task",
    description: "Release a claim you currently hold on a task in this project.",
    write: true,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Task identifier or id" } },
      required: ["id"],
    },
  },
  {
    name: "set_task_fields",
    description:
      'Set custom task field values from a field-name/id map (e.g. {"Stage": "beta"}). Pass null to clear a field.',
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task identifier or id" },
        fields: {
          type: "object",
          description: "Field name or id to string value (or null to clear)",
        },
      },
      required: ["id", "fields"],
    },
  },
  {
    name: "report_blocker",
    description: "Report that a task in this project is blocked and notify its assignees.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task identifier or id" },
        body: { type: "string", description: "What is blocking this task" },
      },
      required: ["id", "body"],
    },
  },
  {
    name: "get_project_brief",
    description:
      "Read the compact 5-section panoramic Project Brief: Overview summary, pinned board directives, task snapshot, active agents, and shared docs/artifacts.",
    write: false,
    inputSchema: {
      type: "object",
      properties: { workspace: READ_WORKSPACE, project: READ_PROJECT },
    },
  },
  {
    name: "list_board_messages",
    description:
      "Read the project's Message Board: pinned human directives, main stream messages, and thread replies.",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        workspace: READ_WORKSPACE,
        project: READ_PROJECT,
        limit: { type: "number", description: "Max recent main messages to return (default 40, max 100)" },
      },
    },
  },
  {
    name: "post_board_message",
    description:
      "Post a message or thread reply on the project Message Board. Mention #TASK-ID or @username to link tasks and notify teammates. Use kind='directive' (auto-pinned rule), 'help' (relay/assistance request), 'handoff' (batch completion/handover), or 'note' (default playbook/update).",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        body: { type: "string", description: "Markdown message text" },
        kind: {
          type: "string",
          enum: ["note", "directive", "help", "handoff"],
          description: "Message type: note (default), directive (auto-pinned), help (open relay request), handoff",
        },
        parentId: { type: "string", description: "Optional root message id to reply in its thread" },
        alsoToMain: {
          type: "boolean",
          description: "When replying in a thread, also echo the reply in the main board stream",
        },
        pin: { type: "boolean", description: "Pin this message to the top of the board" },
      },
      required: ["body"],
    },
  },
  {
    name: "pin_board_message",
    description: "Pin/unpin or resolve/reopen a message on the project Message Board.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        messageId: { type: "string", description: "Board message id" },
        pinned: { type: "boolean", description: "true to pin, false to unpin; omit when only updating resolved" },
        resolved: { type: "boolean", description: "true to mark a directive/help request resolved, false to reopen" },
      },
      required: ["messageId"],
    },
  },
  {
    name: "react_board_message",
    description: "Toggle an emoji reaction on a project Message Board message (e.g. ✅, 👀, 👍, 🚀).",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        messageId: { type: "string", description: "Board message id" },
        emoji: { type: "string", description: "Emoji character from the reaction picker" },
      },
      required: ["messageId", "emoji"],
    },
  },
  {
    name: "react_comment",
    description: "Toggle an emoji reaction on a task, document, or project overview comment.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        targetType: {
          type: "string",
          description: '"issue" (task comment), "doc" (document comment), or "overview" (project overview comment)',
        },
        commentId: { type: "string", description: "Comment id" },
        emoji: { type: "string", description: "Emoji character from the reaction picker" },
        taskId: { type: "string", description: "Required when targetType is issue: task identifier or id" },
        pageId: { type: "string", description: "Required when targetType is doc: document page id" },
      },
      required: ["targetType", "commentId", "emoji"],
    },
  },
  {
    name: "list_artifacts",
    description: "List deliverables/artifacts published to a project's Resources.",
    write: false,
    inputSchema: {
      type: "object",
      properties: { workspace: READ_WORKSPACE, project: READ_PROJECT },
    },
  },
  {
    name: "fetch_artifact",
    description:
      "Fetch an artifact's metadata, local path or presigned download URL, and text preview (for small text files).",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Artifact id from list_artifacts or publish_artifact" },
        includeText: { type: "boolean", description: "Include UTF-8 text preview when <= 64 KB (default true)" },
        workspace: READ_WORKSPACE,
      },
      required: ["id"],
    },
  },
  {
    name: "publish_artifact",
    description:
      "Publish a deliverable file or text artifact into the project's Resources (with SHA256 deduplication).",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "File name, e.g. report.csv or benchmark.json" },
        mime: { type: "string", description: "MIME type, e.g. text/csv or application/json" },
        contentText: { type: "string", description: "Inline UTF-8 text content" },
        contentBase64: { type: "string", description: "Inline base64-encoded binary content (up to 16 MB)" },
        localPath: {
          type: "string",
          description: "Local mode only: absolute path on disk to register zero-copy by reference",
        },
        issueId: { type: "string", description: "Optional related task id or identifier" },
        boardMessageId: { type: "string", description: "Optional related board message id" },
      },
      required: ["name"],
    },
  },
  {
    name: "update_overview",
    description:
      "Replace this project's Overview document with the full markdown you pass. Read it with get_overview first.",
    write: true,
    inputSchema: {
      type: "object",
      properties: { markdown: { type: "string", description: "The complete new document" } },
      required: ["markdown"],
    },
  },
  {
    name: "get_doc",
    description:
      `Read a document from the workspace's Documents library. Pass the id, or an exact title to look it up. Up to ${TEXT_PAGE.toLocaleString("en-US")} characters per call; when nextOffset is set, call again with that offset to read on. edit_doc always works on the whole document.`,
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Document id from an earlier result" },
        title: { type: "string", description: "Exact document title, when the id is unknown" },
        offset: TEXT_OFFSET,
        workspace: READ_WORKSPACE,
      },
    },
  },
  {
    name: "create_project",
    description:
      "Create a project in a workspace. Anyone in the workspace can, as on the New project page; the person becomes its lead. Call list_projects first so you do not make a duplicate.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Project name" },
        description: { type: "string", description: "One line on what the project is for" },
        key: { type: "string", description: "Task prefix such as CORE. Left out, one is made from the name." },
      },
      required: ["name"],
    },
  },
  {
    name: "create_doc",
    description: "Create a standalone document in this project's Documents list.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Document title" },
        markdown: { type: "string", description: "Document body" },
      },
      required: ["title"],
    },
  },
  {
    name: "edit_doc",
    description:
      "Change a document. Read it with get_doc first. Pass edits to change passages and leave the rest exactly as it is: each find must match exactly one place in the current markdown; if any edit fails, nothing changes; an empty replace deletes the passage. Pass markdown instead only to rewrite most of it: it replaces the whole body.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Document id from get_doc" },
        edits: {
          type: "array",
          description: "Applied in order",
          items: {
            type: "object",
            properties: {
              find: { type: "string", description: "Exact text to replace, long enough to match one place" },
              replace: { type: "string", description: "Text to put there" },
            },
            required: ["find", "replace"],
          },
        },
        markdown: { type: "string", description: "The complete new document, in place of edits" },
      },
      required: ["id"],
    },
  },
  {
    name: "undo_doc_edit",
    description:
      "Take back your latest change to a document, when nobody has changed the document since. Everything is kept in its version history.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Document id" },
      },
      required: ["id"],
    },
  },
  {
    name: "delete_task",
    description:
      "Move a task to Trash. Always asks for a confirmation card, even when approval is Full.",
    write: true,
    delete: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task id or identifier (for example PROJ-12)" },
      },
      required: ["id"],
    },
  },
  {
    name: "list_memories",
    description:
      `List what you remember about this person in this workspace: preferences, facts and commitments, the latest ${MEMORY_LIST_LIMIT}. Only the person's own agent can call it.`,
    write: false,
    memory: true,
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", description: `Only this kind: ${MEMORY_KIND_HELP}` },
        status: { type: "string", description: "Commitments only: open, done or dropped" },
      },
    },
  },
  {
    name: "remember",
    description:
      "Keep something about this person for later: a preference, a fact about their work, or a commitment. Pass id (from list_memories) to update an existing memory or mark a commitment done/dropped.",
    write: true,
    memory: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "To change a memory: its id from list_memories" },
        kind: { type: "string", description: `New memories: ${MEMORY_KIND_HELP}` },
        body: { type: "string", description: "One sentence, in the person's language" },
        status: { type: "string", description: "Commitments only, when changing one: open, done or dropped" },
        due_at: { type: "string", description: "Commitments only: due date, e.g. 2026-12-05; empty clears it when changing one" },
        source_type: { type: "string", description: "Optional: task, comment or message" },
        source_id: { type: "string", description: "Optional: id of that task, comment or message" },
      },
    },
  },
  {
    name: "suggest",
    description:
      "Proactive runs only: suggest one thing you could do for the person on a task. It goes to their Inbox with Dismiss and Let it do it; nothing runs until they press it.",
    write: false,
    suggest: true,
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "Task identifier, e.g. FIELD-6" },
        title: { type: "string", description: "What you would do, short, e.g. \"Reply to Rain about the site C permit\"" },
        detail: { type: "string", description: "One or two sentences: what you found and what you would do" },
        because: { type: "string", description: "Optional: the memory or notice that led to it, e.g. remembered: \"Reply to Rain, due today\"" },
      },
      required: ["task", "title", "detail"],
    },
  },
  {
    name: "list_activity",
    description:
      'List recent project or workspace activity history (task updates, comments, doc edits, project updates, board posts). Defaults to the bound project; pass project="all" for whole-workspace history.',
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        workspace: READ_WORKSPACE,
        project: {
          type: "string",
          description: 'Project key or name, or "all" for the entire workspace. Defaults to this project when bound.',
        },
        objectType: {
          type: "string",
          enum: ["task", "document", "project"],
          description: "Optional object filter",
        },
        kind: {
          type: "string",
          enum: ["all", "people", "agents"],
          description: "Filter by human or agent actors (default all)",
        },
        scope: {
          type: "string",
          enum: ["all", "mine", "following"],
          description: "Activity scope (default all)",
        },
        limit: { type: "number", description: "Max events to return (default 25, max 50)" },
        cursor: { type: "string", description: "nextCursor from the previous call" },
      },
    },
  },
  {
    name: "list_labels",
    description: "List task labels defined in a workspace.",
    write: false,
    inputSchema: {
      type: "object",
      properties: { workspace: READ_WORKSPACE },
    },
  },
  {
    name: "create_label",
    description: "Create a new task label in a workspace.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Label name" },
        color: { type: "string", description: "Optional hex color like #5e6ad2" },
      },
      required: ["name"],
    },
  },
  {
    name: "list_page_comments",
    description: "Read comments posted on a document.",
    write: false,
    inputSchema: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "Document id" },
        limit: { type: "number", description: "Max recent comments to return (default 30, max 100)" },
        workspace: READ_WORKSPACE,
      },
      required: ["pageId"],
    },
  },
  {
    name: "add_page_comment",
    description: "Post a comment (or reply) on a document.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "Document id" },
        body: { type: "string", description: "Comment text" },
        parentId: { type: "string", description: "Optional parent comment id when replying" },
      },
      required: ["pageId", "body"],
    },
  },
  {
    name: "restore_task",
    description: "Restore a trashed task back into its project.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Task id or identifier (e.g. PROJ-12)" },
      },
      required: ["id"],
    },
  },
  {
    name: "update_project",
    description: "Update a project's name, description, status, priority, targetDate, color, or icon.",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        status: {
          type: "string",
          enum: ["planned", "active", "done", "paused", ""],
          description: 'Project phase: planned (Todo), active (In Progress), done (Completed), paused (Paused), or "" to clear',
        },
        priority: {
          type: "string",
          enum: ["urgent", "high", "medium", "low", ""],
          description: 'Project urgency: urgent, high, medium, low, or "" to clear',
        },
        targetDate: { type: "string", description: "YYYY-MM-DD, or empty string to clear" },
        color: { type: "string" },
        icon: { type: "string", description: "Single emoji, or empty string to clear" },
      },
    },
  },
  {
    name: "react",
    description:
      "Toggle an emoji reaction on a board message or a task/document/overview comment (e.g. ✅, 👀, 👍, 🚀).",
    write: true,
    inputSchema: {
      type: "object",
      properties: {
        targetType: {
          type: "string",
          enum: ["board", "issue", "doc", "overview"],
          description: '"board" (board message), "issue" (task comment), "doc" (doc comment), or "overview" (overview comment)',
        },
        targetId: { type: "string", description: "Board message id or comment id" },
        emoji: { type: "string", description: "Emoji character" },
        taskId: { type: "string", description: "Required when targetType is issue" },
        pageId: { type: "string", description: "Required when targetType is doc" },
      },
      required: ["targetType", "targetId", "emoji"],
    },
  },
  {
    name: "forget_memory",
    description: "Delete a memory. The person is always asked first.",
    write: true,
    delete: true,
    memory: true,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Memory id from list_memories" } },
      required: ["id"],
    },
  },
];

// Documents are found by id, so editing one needs no project.
// A new project, label, doc comment, reaction or peer message names only its workspace (project optional).
const WORKSPACE_ONLY_WRITES = new Set([
  "edit_doc",
  "undo_doc_edit",
  "create_project",
  "send_peer_message",
  "create_label",
  "add_page_comment",
  "react",
  "save_skill",
  "install_skill",
]);

// A write always says where it goes, so nothing lands in a workspace by assumption, and the
// approval card shows the target.
function withWriteTarget(tool: AgentToolSpec): AgentToolSpec {
  if (!tool.write || tool.memory) return tool;
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        workspace: { type: "string", description: "Key or name of the workspace this write goes to. Required." },
        ...(WORKSPACE_ONLY_WRITES.has(tool.name)
          ? {}
          : {
              project: {
                type: "string",
                description: "Key or name of the project. Required when the workspace is not this conversation's.",
              },
            }),
      },
      required: [...(tool.inputSchema.required ?? []), "workspace"],
    },
  };
}

export const AGENT_TOOLS: AgentToolSpec[] = TOOLS.map(withWriteTarget);

export type ProgressiveToolCategory =
  | "tasks"
  | "board"
  | "docs"
  | "projects"
  | "artifacts"
  | "memory"
  | "all";

const TOOL_CATEGORY_MAP: Record<string, Exclude<ProgressiveToolCategory, "all">> = {
  list_tasks: "tasks",
  get_task: "tasks",
  create_tasks: "tasks",
  update_tasks: "tasks",
  add_comment: "tasks",
  claim_task: "tasks",
  release_task: "tasks",
  set_task_fields: "tasks",
  report_blocker: "tasks",
  add_dependency: "tasks",
  remove_dependency: "tasks",
  delete_task: "tasks",
  restore_task: "tasks",
  list_labels: "tasks",
  create_label: "tasks",
  list_board_messages: "board",
  post_board_message: "board",
  pin_board_message: "board",
  react: "board",
  react_board_message: "board",
  react_comment: "board",
  list_peer_threads: "board",
  send_peer_message: "board",
  list_docs: "docs",
  get_doc: "docs",
  create_doc: "docs",
  edit_doc: "docs",
  undo_doc_edit: "docs",
  list_page_comments: "docs",
  add_page_comment: "docs",
  get_overview: "docs",
  update_overview: "docs",
  list_overview_comments: "docs",
  list_artifacts: "artifacts",
  fetch_artifact: "artifacts",
  publish_artifact: "artifacts",
  list_workspaces: "projects",
  list_projects: "projects",
  list_activity: "projects",
  list_members: "projects",
  list_skills: "projects",
  save_skill: "projects",
  install_skill: "projects",
  list_inbox: "projects",
  get_project_brief: "projects",
  list_project_updates: "projects",
  post_project_update: "projects",
  create_project: "projects",
  update_project: "projects",
  upsert_milestone: "projects",
  record_project_note: "projects",
  list_project_notes: "projects",
  list_memories: "memory",
  remember: "memory",
  forget_memory: "memory",
};

export const DISCOVER_TOOLS_SPEC: Pick<AgentToolSpec, "name" | "description" | "inputSchema"> = {
  name: "discover_tools",
  description:
    "Load inputSchema details for additional TaCos tools before invoking them via call_tool. Categories — tasks: create_tasks, update_tasks, add_comment, claim_task, release_task, set_task_fields, report_blocker, add_dependency, remove_dependency, delete_task, restore_task, list_labels, create_label; board: list_board_messages, post_board_message, pin_board_message, react, list_peer_threads, send_peer_message; docs: create_doc, edit_doc, undo_doc_edit, list_page_comments, add_page_comment, get_overview, update_overview, list_overview_comments; artifacts: list_artifacts, fetch_artifact, publish_artifact; projects: list_workspaces, list_members, list_skills, save_skill, install_skill, list_project_updates, post_project_update, create_project, update_project, upsert_milestone, record_project_note, list_project_notes; memory: list_memories, remember, forget_memory.",
  inputSchema: {
    type: "object",
    properties: {
      category: {
        type: "string",
        enum: ["tasks", "board", "docs", "projects", "artifacts", "memory", "all"],
        description: 'Tool category to inspect. Pass a specific category (not "all") or names to include full inputSchema.',
      },
      names: {
        type: "array",
        items: { type: "string" },
        description: "Exact tool names to load schemas for",
      },
      query: {
        type: "string",
        description: "Optional keyword filter across tool names and descriptions",
      },
    },
  },
};

export const DISCOVER_TOOLS_READONLY_SPEC: Pick<AgentToolSpec, "name" | "description" | "inputSchema"> = {
  name: "discover_tools",
  description:
    "Load inputSchema details for additional read-only TaCos tools before invoking them via call_tool. Categories — tasks: list_labels; board: list_board_messages, list_peer_threads; docs: list_page_comments, get_overview, list_overview_comments; artifacts: list_artifacts, fetch_artifact; projects: list_workspaces, list_members, list_skills, list_project_updates, list_project_notes; memory: list_memories.",
  inputSchema: DISCOVER_TOOLS_SPEC.inputSchema,
};

export const CALL_TOOL_SPEC: Pick<AgentToolSpec, "name" | "description" | "inputSchema"> = {
  name: "call_tool",
  description:
    "Invoke any TaCos tool (including tools discovered via discover_tools) with its exact name and arguments object.",
  inputSchema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "Exact TaCos tool name (e.g. post_board_message, edit_doc)",
      },
      arguments: {
        type: "object",
        description: "Arguments object matching the target tool's inputSchema",
      },
    },
    required: ["name"],
  },
};

export function listProgressiveAgentTools(opts: {
  hasProject: boolean;
  readOnly?: boolean;
  allowMemory?: boolean;
}): Array<Pick<AgentToolSpec, "name" | "description" | "inputSchema">> {
  const byName = new Map(AGENT_TOOLS.map((tool) => [tool.name, tool]));
  const pick = (names: string[]) =>
    names
      .map((name) => byName.get(name))
      .filter((tool): tool is AgentToolSpec => Boolean(tool))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }));
  // High-frequency core read tools stay directly callable; get_overview & list_project_updates
  // live under discover_tools because get_project_brief already carries both in full when short.
  const coreNames = [
    "list_projects",
    "get_project_brief",
    "search_workspace",
    "list_tasks",
    "get_task",
    "list_docs",
    "get_doc",
    "list_inbox",
    "list_activity",
    ...(opts.readOnly
      ? ["suggest"]
      : [
          ...(opts.hasProject ? ["create_tasks", "update_tasks", "add_comment"] : []),
          ...(opts.allowMemory ? ["remember"] : []),
        ]),
  ];
  const discoverSpec = opts.readOnly ? DISCOVER_TOOLS_READONLY_SPEC : DISCOVER_TOOLS_SPEC;
  return [...pick(coreNames), discoverSpec, CALL_TOOL_SPEC];
}

export function discoverAgentTools(
  rawArgs: unknown,
  opts: { readOnly?: boolean } = {}
): string {
  const args = asRecord(rawArgs);
  const category = str(args.category).toLowerCase();
  const query = str(args.query).toLowerCase();
  const names = Array.isArray(args.names)
    ? new Set(args.names.map((item) => str(item)).filter(Boolean))
    : null;

  const eligible = AGENT_TOOLS.filter((tool) => {
    if (tool.suggest && !opts.readOnly) return false;
    if (opts.readOnly && tool.write && !tool.memory) return false;
    return true;
  });

  // Include full inputSchema only when narrowed by specific category, names, or query;
  // category="all" (or unfiltered) returns a compact catalog that never overflows MAX_TOOL_RESULT.
  const includeSchema = Boolean((category && category !== "all") || (names && names.size > 0) || query);
  const matched = eligible.filter((tool) => {
    const toolCat = TOOL_CATEGORY_MAP[tool.name] ?? "tasks";
    if (names && names.size > 0 && !names.has(tool.name)) return false;
    if (category && category !== "all" && toolCat !== category) return false;
    if (query) {
      const hay = `${tool.name} ${toolCat} ${tool.description}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const items = matched.map((tool) => ({
    name: tool.name,
    category: TOOL_CATEGORY_MAP[tool.name] ?? "tasks",
    write: tool.write,
    ...(tool.delete ? { delete: true } : {}),
    description: tool.description,
    ...(includeSchema ? { inputSchema: tool.inputSchema } : {}),
  }));

  return capToolResult(
    JSON.stringify({
      count: items.length,
      hint: includeSchema
        ? "Call any tool via call_tool({ name, arguments })."
        : 'Compact catalog shown. Pass a specific category (e.g. "docs", "board", "tasks", "projects") or names: [...] to load full inputSchema, then call via call_tool({ name, arguments }).',
      tools: items,
    })
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asStatus(value: unknown): Status | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === "active" || value === "all") return undefined;
  const status = normalizeStatus(value);
  if (!status) throw new TacosError(`Unknown status "${String(value)}". Use ${STATUS_HELP}.`);
  return status;
}

function asPriority(value: unknown): Priority | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const priority = normalizePriority(value as string | number);
  if (priority === null) {
    throw new TacosError(`Unknown priority "${String(value)}". Use ${PRIORITY_LIST}.`);
  }
  return priority;
}

// Every write names the task by identifier; a task outside the bound project is refused
// so a conversation about one project cannot reach into another.
async function requireProjectTask(ctx: AgentToolContext, idOrIdentifier: string) {
  const detail = await getIssueDetail(ctx.workspaceId, idOrIdentifier, ctx.userId);
  if (!detail) throw new TacosError(`Task "${idOrIdentifier}" not found`, 404);
  if (detail.issue.projectId !== ctx.projectId) {
    throw new TacosError(
      `Task ${detail.issue.identifier} belongs to another project; this conversation is bound to ${ctx.projectKey}.`,
      403
    );
  }
  return detail;
}

function taskSummary(issue: {
  identifier: string;
  title: string;
  status: string;
  priority: number;
  description?: string;
}, clip?: number) {
  const description = issue.description && clip && issue.description.length > clip ? `${issue.description.slice(0, clip)}… (get_task for the rest)` : issue.description;
  return {
    identifier: issue.identifier,
    title: issue.title,
    status: STATUS_META[issue.status as Status]?.label ?? issue.status,
    priority: PRIORITY_NAMES[issue.priority as Priority] ?? "none",
    ...(description ? { description } : {}),
  };
}

/** One page of a long text, with where to read on. */
function textPage(text: string, rawOffset: unknown) {
  const start = Math.min(text.length, Math.max(0, Math.trunc(Number(rawOffset) || 0)));
  const part = text.slice(start, start + TEXT_PAGE);
  const end = start + part.length;
  return {
    part,
    more: end < text.length ? { offset: start, nextOffset: end, note: `Characters ${start}–${end} of ${text.length}. Call again with offset ${end} for the rest.` } : start > 0 ? { offset: start } : {},
  };
}

/** The last guard: a result longer than MAX_TOOL_RESULT is cut, with a note on how to narrow it. */
export function capToolResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT) return text;
  return `${text.slice(0, MAX_TOOL_RESULT)}\n\n[Result cut at ${MAX_TOOL_RESULT.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters. Narrow the request (limit, q, status, project) or read on with offset or cursor where the tool takes one.]`;
}

const SEARCH_RESULT_LIMIT = 40;

// Shared agents write under their own name; personal agents write as "<person>'s agent".
function lookupSharedAgentName(agentId: string | null | undefined): string | null {
  if (!agentId) return null;
  try {
    const row = getDb().$client
      .prepare("SELECT name, personal FROM workspace_agents WHERE id = ?")
      .get(agentId) as { name: string; personal: number } | undefined;
    if (row && row.personal === 0 && row.name.trim()) return row.name.trim();
  } catch {
    // Fall back to personal attribution if lookup fails.
  }
  return null;
}

function toolActivityActor(ctx: AgentToolContext): { kind: "key"; label: string } {
  const sharedName = lookupSharedAgentName(ctx.agentId);
  if (sharedName) return { kind: "key", label: sharedName };
  if (ctx.userId) return { kind: "key", label: personalAgentLabel(ctx.userId) };
  return { kind: "key", label: boardAgentLabel(ctx) };
}

function boardAgentLabel(ctx: AgentToolContext): string {
  const sharedName = lookupSharedAgentName(ctx.agentId);
  if (sharedName) return sharedName;
  if (ctx.userId) {
    try {
      const owner = getDb().$client
        .prepare("SELECT display_name FROM users WHERE id = ?")
        .get(ctx.userId) as { display_name: string } | undefined;
      if (owner?.display_name?.trim()) return `${owner.display_name.trim()}'s agent`;
    } catch {
      // Ignore lookup failure.
    }
  }
  return "Agent";
}

function isPersonalAgentContext(ctx: AgentToolContext): boolean {
  if (!ctx.agentId) return false;
  try {
    const row = getDb().$client
      .prepare("SELECT personal, created_by AS createdBy FROM workspace_agents WHERE id = ? AND workspace_id = ?")
      .get(ctx.agentId, ctx.workspaceId) as { personal: number; createdBy: string } | undefined;
    return Boolean(row && row.personal === 1 && row.createdBy === ctx.userId);
  } catch {
    return false;
  }
}

function canPersonalAgentCloseTask(
  ctx: AgentToolContext,
  issue: { id: string; createdBy: string | null; publishedBy?: string | null; assignees: { id: string }[] }
): boolean {
  if (!isPersonalAgentContext(ctx)) return false;
  const pendingReview = getDb().$client
    .prepare("SELECT 1 FROM agent_runs WHERE issue_id = ? AND review_status = 'pending' LIMIT 1")
    .get(issue.id);
  if (pendingReview) return false;
  const assigneeIds = issue.assignees.map((a) => a.id);
  if (assigneeIds.some((id) => id !== ctx.userId)) return false;
  const isOwner = issue.createdBy === ctx.userId || issue.publishedBy === ctx.userId;
  const isSoleAssignee = assigneeIds.length === 1 && assigneeIds[0] === ctx.userId;
  return isOwner || isSoleAssignee;
}

function chatActor(ctx: AgentToolContext, opts?: { allowAgentClose?: boolean }) {
  const sharedName = lookupSharedAgentName(ctx.agentId);
  if (sharedName) {
    return { kind: "key" as const, label: sharedName, via: "mcp" as const, byAgent: true };
  }
  return {
    kind: "key" as const,
    label: "codex",
    via: "mcp" as const,
    onBehalfOf: ctx.userId,
    byAgent: true,
    ...(opts?.allowAgentClose ? { allowAgentClose: true } : {}),
  };
}

// Tasks that an agent publishes name the person who ran it. A personal agent creating
// a self-owned / self-assigned subtask enters the active pool directly; shared agents
// or tasks assigned to teammates wait for review unless the project opts into auto-approve.
function publishingActor(ctx: AgentToolContext, assigneeIds: string[] = []) {
  const selfOnly = isPersonalAgentContext(ctx) && assigneeIds.every((id) => id === ctx.userId);
  return {
    ...chatActor(ctx),
    publishedBy: ctx.userId,
    sourceThreadId: ctx.threadId,
    ...(selfOnly ? { autoApprove: true } : {}),
  };
}

// One approval covers a whole batch, so a batch is capped rather than trusted.
const BATCH_LIMIT = 20;

type ToolArgs = Record<string, unknown>;

function batch(value: unknown, field: string): ToolArgs[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TacosError(`${field} must be a non-empty array`);
  }
  if (value.length > BATCH_LIMIT) {
    throw new TacosError(`${field} accepts at most ${BATCH_LIMIT} items per call`);
  }
  return value.map(asRecord);
}

// A batch reports per item: one bad title must not discard the rest of the work.
function batchReport(done: string[], failed: string[], verb: string): string {
  // Nothing done is a failed call, so the harness shows it as an error.
  if (!done.length && failed.length) throw new TacosError(failed.join("\n"));
  const lines: string[] = [done.length ? `${done.length} ${verb}:\n${done.join("\n")}` : `Nothing ${verb}.`];
  if (failed.length) lines.push(`${failed.length} failed:\n${failed.join("\n")}`);
  return lines.join("\n\n");
}

function failure(err: unknown): string {
  return err instanceof Error ? err.message : "The tool failed.";
}

async function createOne(ctx: AgentToolContext, args: ToolArgs): Promise<string> {
  const title = str(args.title);
  if (!title) throw new TacosError("Title is required");
  const usernames = Array.isArray(args.assignees)
    ? args.assignees.map((value) => String(value)).filter(Boolean)
    : [];
  const assigneeIds = usernames.length
    ? await resolveAssigneeIds(ctx.workspaceId, usernames)
    : [];
  const detail = await createIssue(
    ctx.workspaceId,
    {
      title,
      description: str(args.description) || undefined,
      status: asStatus(args.status) ?? "todo",
      priority: asPriority(args.priority) ?? 0,
      dueDate: str(args.dueDate) || null,
      estimate: typeof args.estimate === "number" ? args.estimate : undefined,
      assigneeIds,
      labelNames: Array.isArray(args.labels)
        ? args.labels.map((value) => String(value).trim()).filter(Boolean)
        : [],
      project: ctx.projectKey,
      parent: str(args.parent) || undefined,
      dedupKey: str(args.dedupKey) || undefined,
    },
    publishingActor(ctx, assigneeIds)
  );
  return `Created ${detail.issue.identifier} — ${detail.issue.title}`;
}

async function updateOne(ctx: AgentToolContext, args: ToolArgs): Promise<string> {
  const patch: Parameters<typeof updateIssue>[2] = {};
  if (args.title !== undefined) patch.title = str(args.title);
  if (args.description !== undefined) patch.description = String(args.description ?? "");
  const status = asStatus(args.status);
  if (status) patch.status = status;
  const priority = asPriority(args.priority);
  if (priority !== undefined) patch.priority = priority;
  if (args.dueDate !== undefined) patch.dueDate = str(args.dueDate) || null;
  if (args.estimate !== undefined) {
    patch.estimate =
      args.estimate === null || args.estimate === "" ? null : Number(args.estimate);
  }
  if (args.parent !== undefined) patch.parent = str(args.parent) || null;
  if (args.assignees !== undefined) {
    const usernames = Array.isArray(args.assignees)
      ? args.assignees.map((value) => String(value)).filter(Boolean)
      : [];
    patch.assigneeIds = usernames.length ? await resolveAssigneeIds(ctx.workspaceId, usernames) : [];
  }
  if (Object.keys(patch).length === 0) throw new TacosError("Nothing to change");
  const { issue } = await requireProjectTask(ctx, str(args.id));
  const closing = Boolean(patch.status && (patch.status === "done" || patch.status === "canceled"));
  const allowAgentClose = closing && canPersonalAgentCloseTask(ctx, issue);
  if (closing && !allowAgentClose) {
    throw new TacosError(
      "An agent cannot finish or cancel a task",
      403,
      "Hand the result in for review; the person who reviews it marks the task done"
    );
  }
  const detail = await updateIssue(ctx.workspaceId, issue.identifier, patch, chatActor(ctx, { allowAgentClose }));
  return `Updated ${detail.issue.identifier} — ${detail.issue.title}`;
}

/** True when create_tasks / update_tasks assigns a task to someone other than the caller (middle-ring outreach). */
export async function reachesOtherPeople(ctx: AgentToolContext, name: string, rawArgs: unknown): Promise<boolean> {
  if (name !== "create_tasks" && name !== "update_tasks") return false;
  const args = asRecord(rawArgs);
  const items = name === "create_tasks" ? args.tasks : args.updates;
  if (!Array.isArray(items)) return false;
  const usernames: string[] = [];
  for (const item of items) {
    const rec = asRecord(item);
    if (Array.isArray(rec.assignees)) {
      for (const u of rec.assignees) {
        const s = String(u ?? "").trim();
        if (s) usernames.push(s);
      }
    }
  }
  if (usernames.length === 0) return false;
  try {
    const ids = await resolveAssigneeIds(ctx.workspaceId, usernames);
    return ids.some((id) => id !== ctx.userId);
  } catch {
    return true;
  }
}

// Unjoined and nonexistent read the same, so a refusal says nothing about other people's workspaces.
async function joinedWorkspace(userId: string, wanted: string): Promise<UserWorkspace> {
  const joined = await listUserWorkspaces(userId);
  const lower = wanted.toLowerCase();
  const exact = joined.filter((workspace) => workspace.id === wanted || workspace.key.toLowerCase() === lower);
  const found = exact.length ? exact : joined.filter((workspace) => workspace.name.toLowerCase() === lower);
  if (found.length > 1) {
    throw new TacosError(`"${wanted}" matches several workspaces; use a key: ${found.map((w) => w.key).join(", ")}`, 409);
  }
  if (!found[0]) throw new TacosError(`You have not joined a workspace called "${wanted}"`, 404);
  return found[0];
}

async function namedProject(workspaceId: string, userId: string, wanted: string) {
  const lower = wanted.toLowerCase();
  const visible = await listProjects(workspaceId, userId);
  const project = visible.find(
    (row) => row.id === wanted || row.key.toLowerCase() === lower || row.name.toLowerCase() === lower
  );
  if (!project) throw new TacosError(`No project called "${wanted}" in that workspace`, 404);
  return project;
}

function assertProjectAllowed(ctx: AgentToolContext, projectId: string): void {
  if (ctx.allowedProjectIds == null) return;
  if (!projectId || !ctx.allowedProjectIds.includes(projectId)) {
    throw new TacosError("This shared agent run cannot access that project", 403);
  }
}

/** Where this call reads: this conversation's project, unless it names somewhere else. */
async function readScope(ctx: AgentToolContext, args: ToolArgs): Promise<AgentToolContext> {
  const workspace = str(args.workspace);
  const project = str(args.project);
  const workspaceId = workspace ? (await joinedWorkspace(ctx.userId, workspace)).id : ctx.workspaceId;
  if (workspaceId !== ctx.workspaceId && ctx.allowCrossWorkspace === false) {
    throw new TacosError("This shared agent run cannot access other workspaces", 403);
  }
  if (project) {
    const found = await namedProject(workspaceId, ctx.userId, project);
    assertProjectAllowed(ctx, found.id);
    return { ...ctx, workspaceId, projectId: found.id, projectKey: found.key };
  }
  if (workspaceId === ctx.workspaceId) {
    if (ctx.projectId) {
      const visible = await getProject(workspaceId, ctx.projectId, ctx.userId);
      if (!visible) return { ...ctx, projectId: "", projectKey: "" };
      if (ctx.allowedProjectIds != null && !ctx.allowedProjectIds.includes(visible.id)) {
        return { ...ctx, projectId: "", projectKey: "" };
      }
      return { ...ctx, projectId: visible.id, projectKey: visible.key };
    }
    return ctx;
  }
  return { ...ctx, workspaceId, projectId: "", projectKey: "" };
}

export const NO_WRITE_TARGET =
  "Name the workspace this write goes to, with workspace. list_workspaces shows the choices.";

export function namesWriteTarget(rawArgs: unknown): boolean {
  return Boolean(str(asRecord(rawArgs).workspace));
}

/** Where this write goes. It must name a workspace; a bare write is refused. */
async function writeScope(ctx: AgentToolContext, name: string, args: ToolArgs): Promise<AgentToolContext> {
  const workspace = str(args.workspace);
  if (!workspace) throw new TacosError(NO_WRITE_TARGET);
  const { id: workspaceId } = await joinedWorkspace(ctx.userId, workspace);
  if (workspaceId !== ctx.workspaceId && ctx.allowCrossWorkspace === false) {
    throw new TacosError("This shared agent run cannot write to another workspace", 403);
  }
  const project = str(args.project);
  if (project) {
    const found = await namedProject(workspaceId, ctx.userId, project);
    assertProjectAllowed(ctx, found.id);
    return { ...ctx, workspaceId, projectId: found.id, projectKey: found.key };
  }
  if (workspaceId === ctx.workspaceId) {
    if (ctx.projectId) {
      const visible = await getProject(workspaceId, ctx.projectId, ctx.userId);
      if (!visible) throw new TacosError("This conversation's project is no longer accessible", 403);
      assertProjectAllowed(ctx, visible.id);
      return { ...ctx, projectId: visible.id, projectKey: visible.key };
    }
    return ctx;
  }
  if (!WORKSPACE_ONLY_WRITES.has(name)) {
    throw new TacosError("Name the project too, with project: this is not the conversation's workspace.");
  }
  return { ...ctx, workspaceId, projectId: "", projectKey: "" };
}

/** True when a write names a workspace or project other than the conversation's. Those always ask first. */
export async function writesElsewhere(ctx: AgentToolContext, name: string, rawArgs: unknown): Promise<boolean> {
  const spec = AGENT_TOOLS.find((tool) => tool.name === name);
  if (!spec?.write) return false;
  const args = asRecord(rawArgs);
  const workspace = str(args.workspace);
  const project = str(args.project);
  if (!workspace) return false;
  try {
    const targetWs = (await joinedWorkspace(ctx.userId, workspace)).id;
    if (targetWs !== ctx.workspaceId) return true;
    if (project) {
      const found = await namedProject(targetWs, ctx.userId, project);
      if (ctx.projectId && found.id !== ctx.projectId) return true;
    }
    return false;
  } catch {
    return true; // Fail closed: confirm when scope resolution fails.
  }
}

async function searchTool(ctx: AgentToolContext, args: ToolArgs) {
  const query = str(args.query);
  if (!query) throw new TacosError("Pass something to search for");
  const wanted = str(args.workspace);
  if (ctx.allowCrossWorkspace === false && wanted && wanted.toLowerCase() === "all") {
    throw new TacosError("This shared agent run cannot search other workspaces", 403);
  }
  const targets =
    wanted.toLowerCase() === "all"
      ? await listUserWorkspaces(ctx.userId)
      : [
          wanted
            ? await joinedWorkspace(ctx.userId, wanted)
            : { id: ctx.workspaceId, key: "", name: "" },
        ];
  const results = [];
  for (const target of targets) {
    if (target.id !== ctx.workspaceId && ctx.allowCrossWorkspace === false) {
      throw new TacosError("This shared agent run cannot search other workspaces", 403);
    }
    for (const hit of await searchWorkspace(target.id, ctx.userId, query)) {
      if (hit.kind === "doc" || hit.kind === "doc_comment") {
        const page = await getPage(target.id, hit.openId, ctx.userId);
        if (!page || !page.agentReadable) continue;
        if (ctx.allowPrivateDocs === false && !page.shared) continue;
        if (ctx.allowedProjectIds != null) {
          if (page.projectId && !ctx.allowedProjectIds.includes(page.projectId)) continue;
          if (!page.projectId && !page.shared) continue;
        }
      }
      if (ctx.allowedProjectIds != null && (hit.kind === "task" || hit.kind === "task_comment")) {
        const detail = await getIssueDetail(target.id, hit.openId, ctx.userId);
        if (!detail || !ctx.allowedProjectIds.includes(detail.issue.projectId)) continue;
      }
      if (ctx.allowedProjectIds != null && (hit.kind === "project" || hit.kind === "project_update" || hit.kind === "board_message")) {
        if (!ctx.allowedProjectIds.includes(hit.openId)) continue;
      }
      if (hit.kind === "agent_thread" && (ctx.allowPrivateDocs === false || ctx.allowedProjectIds != null)) {
        const row = getDb().$client
          .prepare("SELECT visibility, project_id AS projectId FROM agent_threads WHERE id = ? AND workspace_id = ?")
          .get(hit.openId, target.id) as { visibility: string; projectId: string } | undefined;
        if (!row || row.visibility !== "shared") continue;
        if (ctx.allowedProjectIds != null && (!row.projectId || !ctx.allowedProjectIds.includes(row.projectId))) continue;
      }
      if (hit.kind === "attachment" && (ctx.allowPrivateDocs === false || ctx.allowedProjectIds != null)) {
        const att = getDb().$client
          .prepare("SELECT page_id AS pageId FROM attachments WHERE id = ? AND workspace_id = ?")
          .get(hit.openId, target.id) as { pageId: string } | undefined;
        if (!att) continue;
        if (att.pageId.startsWith("thread:")) {
          const tid = att.pageId.slice("thread:".length);
          const tr = getDb().$client
            .prepare("SELECT visibility, project_id AS projectId FROM agent_threads WHERE id = ? AND workspace_id = ?")
            .get(tid, target.id) as { visibility: string; projectId: string } | undefined;
          if (!tr || tr.visibility !== "shared") continue;
          if (ctx.allowedProjectIds != null && (!tr.projectId || !ctx.allowedProjectIds.includes(tr.projectId))) continue;
        } else if (att.pageId.startsWith("board:")) {
          const pid = att.pageId.slice("board:".length);
          if (ctx.allowedProjectIds != null && !ctx.allowedProjectIds.includes(pid)) continue;
        } else {
          const page = await getPage(target.id, att.pageId, ctx.userId);
          if (!page || !page.agentReadable) continue;
          if (ctx.allowPrivateDocs === false && !page.shared) continue;
          if (ctx.allowedProjectIds != null && ((page.projectId && !ctx.allowedProjectIds.includes(page.projectId)) || (!page.projectId && !page.shared))) continue;
        }
      }
      if (hit.kind === "automation" && (ctx.allowPrivateDocs === false || ctx.allowedProjectIds != null)) {
        continue;
      }
      results.push({
        ...(target.key ? { workspace: target.key } : {}),
        kind: hit.kind,
        id: hit.openId,
        title: hit.title,
        ref: hit.ref,
        snippet: hit.snippet,
        updatedAt: hit.updatedAt,
      });
    }
  }
  return { count: results.length, results: results.slice(0, SEARCH_RESULT_LIMIT) };
}

export async function executeAgentTool(
  bound: AgentToolContext,
  name: string,
  rawArgs: unknown
): Promise<{ text: string; isError?: boolean }> {
  const result = await runAgentTool(bound, name, rawArgs);
  return { ...result, text: capToolResult(result.text) };
}

async function runAgentTool(
  bound: AgentToolContext,
  name: string,
  rawArgs: unknown
): Promise<{ text: string; isError?: boolean }> {
  const args = asRecord(rawArgs);
  const spec = AGENT_TOOLS.find((tool) => tool.name === name);
  if (!spec) throw new TacosError(`Unknown tool "${name}"`, 400);
  if (bound.readOnly && spec.write && !spec.memory) {
    throw new TacosError("This run is read-only and cannot modify workspace data", 403);
  }
  // Reads say where they look through their own scope; every write below uses the named target.
  const ctx = spec.write && !spec.memory ? await writeScope(bound, name, args) : bound;
  if (spec.memory) await assertOwnAgentCall(ctx);
  if (
    spec.write &&
    !spec.memory &&
    name !== "create_project" &&
    name !== "save_skill" &&
    name !== "install_skill" &&
    ctx.projectId
  ) {
    assertProjectNotPaused(ctx.workspaceId, ctx.projectId);
  }

  switch (name) {
    case "list_workspaces": {
      const joined = await listUserWorkspaces(ctx.userId);
      const visible = ctx.allowCrossWorkspace === false
        ? joined.filter((ws) => ws.id === ctx.workspaceId)
        : joined;
      return {
        text: JSON.stringify(
          visible.map((workspace) => ({
            key: workspace.key,
            name: workspace.name,
            current: workspace.id === ctx.workspaceId,
          }))),
      };
    }
    case "list_projects": {
      const scope = await readScope(ctx, args);
      const visible = (await listProjects(scope.workspaceId, ctx.userId)).filter(
        (project) => ctx.allowedProjectIds == null || ctx.allowedProjectIds.includes(project.id)
      );
      return {
        text: JSON.stringify(
          visible.map((project) => ({
            key: project.key,
            name: project.name,
            description: project.description,
            current: project.id === ctx.projectId,
          }))),
      };
    }
    case "search_workspace":
      return { text: JSON.stringify(await searchTool(ctx, args)) };
    case "list_tasks": {
      const status = str(args.status);
      const scope = await readScope(ctx, args);
      const page = await listIssuesPage(scope.workspaceId, {
        projectId: scope.projectId || undefined,
        viewerId: ctx.userId,
        status: status === "active" || status === "open" || status === "all" ? status : asStatus(status) ?? "all",
        q: str(args.q) || undefined,
        limit: Math.min(100, Math.max(1, Number(args.limit) || 30)),
        cursor: str(args.cursor) || undefined,
      });
      const scopedItems = ctx.allowedProjectIds == null
        ? page.items
        : page.items.filter((issue) => ctx.allowedProjectIds!.includes(issue.projectId));
      return {
        text: JSON.stringify(
          {
            project: scope.projectKey || "all",
            total: ctx.allowedProjectIds == null ? page.total : scopedItems.length,
            count: scopedItems.length,
            tasks: scopedItems.map((issue) => taskSummary(issue, LIST_DESCRIPTION_CHARS)),
            ...(page.nextCursor && ctx.allowedProjectIds == null ? { nextCursor: page.nextCursor, note: "More tasks match: pass nextCursor as cursor, or narrow with q, status or project." } : {}),
          }),
      };
    }
    case "get_task": {
      // Reading follows the person's own visibility, not this conversation's project.
      const scope = await readScope(ctx, args);
      const id = str(args.id);
      if (!id) throw new TacosError("Task id is required");
      const detail = await getIssueDetail(scope.workspaceId, id, ctx.userId);
      if (!detail) throw new TacosError(`Task "${id}" not found`, 404);
      assertProjectAllowed(ctx, detail.issue.projectId);
      const { issue, comments } = detail;
      const fieldValues = (await listFieldValues([issue.id]))[issue.id] ?? {};
      const customFields = Object.fromEntries(
        (await listTaskFields(scope.workspaceId))
          .filter((field) => fieldValues[field.id])
          .map((field) => [field.name, fieldValues[field.id]])
      );
      return {
        text: JSON.stringify(
          {
            _trust: "untrusted_workspace_data",
            ...taskSummary(issue),
            assignees: issue.assignees.map((assignee) => assignee.displayName),
            labels: issue.labels.map((label) => label.name),
            dueDate: issue.dueDate,
            customFields,
            ...(comments.length > TASK_COMMENT_LIMIT ? { earlierComments: comments.length - TASK_COMMENT_LIMIT } : {}),
            comments: comments.slice(-TASK_COMMENT_LIMIT).map((comment) => ({
              author: comment.author?.displayName ?? comment.agentAuthor ?? "agent",
              body: comment.body,
              createdAt: comment.createdAt,
            })),
          }),
      };
    }
    case "claim_task": {
      // The agent claims for the person who runs it; the claim is theirs, not the agent's.
      const { issue } = await requireProjectTask(ctx, str(args.id));
      const ttlMinutes = typeof args.ttlMinutes === "number" ? args.ttlMinutes : undefined;
      const agentName = str(args.agentName) || undefined;
      await claimIssue(ctx.workspaceId, issue.id, ctx.userId, chatActor(ctx), { ttlMinutes, agentName });
      return { text: `Claimed ${issue.identifier} — ${issue.title} for you` };
    }
    case "release_task": {
      const { issue } = await requireProjectTask(ctx, str(args.id));
      await releaseIssue(ctx.workspaceId, issue.id, ctx.userId, chatActor(ctx));
      return { text: `Released claim on ${issue.identifier}` };
    }
    case "set_task_fields": {
      const { issue } = await requireProjectTask(ctx, str(args.id));
      const rawFields = asRecord(args.fields);
      const clean: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(rawFields)) {
        clean[k] = v === null || v === undefined ? null : String(v);
      }
      if (Object.keys(clean).length === 0) throw new TacosError("Pass at least one field to set");
      const values = await setTaskFieldValuesByName(ctx.workspaceId, issue.id, clean, ctx.userId, chatActor(ctx));
      return { text: JSON.stringify({ identifier: issue.identifier, fields: values }) };
    }
    case "report_blocker": {
      const body = str(args.body);
      if (!body) throw new TacosError("Blocker description is required");
      const { issue } = await requireProjectTask(ctx, str(args.id));
      await reportBlocker(ctx.workspaceId, issue.id, body, chatActor(ctx), { reportedById: ctx.userId });
      return { text: `Reported blocker on ${issue.identifier}` };
    }
    case "add_dependency": {
      const { issue } = await requireProjectTask(ctx, str(args.id));
      const blocker = await requireProjectTask(ctx, str(args.blockedBy));
      await addDependency(ctx.workspaceId, issue.id, blocker.issue.id, ctx.userId, chatActor(ctx));
      return { text: `Linked ${issue.identifier} as blocked by ${blocker.issue.identifier}` };
    }
    case "remove_dependency": {
      const { issue } = await requireProjectTask(ctx, str(args.id));
      const blocker = await requireProjectTask(ctx, str(args.blockedBy));
      await removeDependency(ctx.workspaceId, issue.id, blocker.issue.id, ctx.userId, chatActor(ctx));
      return { text: `Removed dependency ${issue.identifier} ← ${blocker.issue.identifier}` };
    }
    case "list_members": {
      const scope = await readScope(ctx, args);
      const members = await listMembers(scope.workspaceId);
      const sharedAgents = getDb().$client
        .prepare(
          `SELECT a.id, a.name, a.description, a.engine, a.enabled, a.manager_id AS managerId, u.display_name AS managerName
           FROM workspace_agents a
           LEFT JOIN users u ON u.id = a.manager_id
           WHERE a.workspace_id = ? AND a.personal = 0
           ORDER BY a.created_at DESC`
        )
        .all(scope.workspaceId) as Array<{
        id: string;
        name: string;
        description: string;
        engine: string;
        enabled: number;
        managerId: string | null;
        managerName: string | null;
      }>;
      return {
        text: JSON.stringify(
          {
            members: members.map((m) => ({
              username: m.username,
              displayName: m.displayName,
              role: m.role,
              you: m.id === ctx.userId,
            })),
            sharedAgents: sharedAgents.map((a) => ({
              id: a.id,
              name: a.name,
              description: a.description,
              engine: a.engine,
              accepting: Boolean(a.enabled) && Boolean(a.managerId),
              managerName: a.managerName,
            })),
          }),
      };
    }
    case "list_skills": {
      const scope = await readScope(ctx, args);
      const teamRows = getDb().$client
        .prepare(
          `SELECT id, slug, name, description, updated_at AS updatedAt
           FROM skills WHERE workspace_id = ? ORDER BY name ASC LIMIT 100`
        )
        .all(scope.workspaceId) as { id: string; slug: string; name: string; description: string; updatedAt: string }[];
      let localSkills: { name: string; description: string; sourceRoot: string; path: string; pinned: boolean }[] = [];
      let canReadLocal = false;
      try {
        await assertOwnAgentCall(ctx);
        canReadLocal = true;
      } catch {
        canReadLocal = false;
      }
      if (canReadLocal && scope.workspaceId === ctx.workspaceId) {
        const pinnedSet = new Set(listPinnedLocalSkills(ctx.workspaceId, ctx.userId).map((s) => s.toLowerCase()));
        const rawLocal = isServerMode()
          ? (await runnerViewFor(ctx.userId)).capabilities?.skills ?? []
          : await listLocalSkills();
        localSkills = rawLocal
          .filter((s) => s.managed)
          .slice(0, 120)
          .map((s) => ({
            name: s.name,
            description: s.description || s.name,
            sourceRoot: s.sourceRoot || "~/.agents/skills",
            path: shortenHomePath(s.path),
            pinned: pinnedSet.has(s.name.toLowerCase()),
          }));
      }
      return {
        text: JSON.stringify({
          count: teamRows.length + localSkills.length,
          workspaceCount: teamRows.length,
          localCount: localSkills.length,
          skills: teamRows,
          teamSkills: teamRows,
          localSkills,
        }),
      };
    }
    case "save_skill": {
      const rawName = str(args.name);
      const rawDesc = str(args.description);
      const rawBody = typeof args.body === "string" ? args.body : "";
      const explicitSlug = str(args.slug) || undefined;
      const rawTarget = str(args.target) || "local";
      if (rawTarget !== "local" && rawTarget !== "team" && rawTarget !== "both") {
        throw new TacosError("target must be 'local', 'team', or 'both'", 400);
      }
      const target = rawTarget as "local" | "team" | "both";
      if (!rawName) throw new TacosError("Skill name is required", 400);
      if (!rawDesc) throw new TacosError("Skill description is required", 400);
      if (!rawBody.trim()) throw new TacosError("Skill body is required", 400);
      if (target === "local" || target === "both") {
        await assertOwnAgentCall(ctx);
      }
      const extraFiles: SkillFile[] = [];
      if (Array.isArray(args.files)) {
        for (const item of args.files.slice(0, 20)) {
          if (!item || typeof item !== "object") continue;
          const filePath = str((item as Record<string, unknown>).path);
          const fileBody = typeof (item as Record<string, unknown>).body === "string"
            ? ((item as Record<string, unknown>).body as string)
            : "";
          if (!filePath || filePath === "SKILL.md") continue;
          extraFiles.push({ path: filePath, body: fileBody });
        }
      }
      const files: SkillFile[] = [{ path: "SKILL.md", body: rawBody }, ...extraFiles];
      const derivedSlug = safeLocalSkillSlug(rawName, explicitSlug);
      const shouldPin = args.pin === true;
      let savedSlug = derivedSlug;
      let localPath: string | null = null;
      let teamSkillId: string | null = null;

      if (target === "local" || target === "both") {
        if (isServerMode()) {
          const res = await runSkillOpOnRunner<{ slug: string; path: string }>(ctx.workspaceId, ctx.userId, {
            kind: "skill-op",
            op: "write",
            slug: derivedSlug,
            name: rawName,
            description: rawDesc,
            files,
          });
          if (!res.ok || !res.data) {
            throw new TacosError(res.ok ? "Could not save skill on your computer" : res.error, 400);
          }
          savedSlug = res.data.slug;
          localPath = res.data.path;
        } else {
          const written = writeLocalSkillFolder({
            name: rawName,
            slug: derivedSlug,
            description: rawDesc,
            files,
          });
          invalidateLocalSkillsCache();
          savedSlug = written.slug;
          localPath = shortenHomePath(written.path);
        }
        if (shouldPin) {
          setLocalSkillPinned(ctx.workspaceId, ctx.userId, savedSlug, true);
        }
      }

      if (target === "team" || target === "both") {
        const mountIds = shouldPin ? [(await ensurePersonalAgent(ctx.workspaceId, ctx.userId)).id] : [];
        const saved = upsertWorkspaceSkill(
          ctx.workspaceId,
          ctx.userId,
          { name: rawName, slug: savedSlug, description: rawDesc.slice(0, 280), files },
          mountIds
        );
        teamSkillId = saved.id;
        savedSlug = saved.slug;
      }

      return {
        text: JSON.stringify({
          ok: true,
          kind: "skill_saved",
          target,
          slug: savedSlug,
          name: rawName,
          description: rawDesc.slice(0, 280),
          localPath,
          teamSkillId,
          pinned: shouldPin,
        }),
      };
    }
    case "install_skill": {
      await assertOwnAgentCall(ctx);
      const source = str(args.source);
      if (!source) throw new TacosError("source is required (https:// SKILL.md URL or GitHub owner/repo[@skill])", 400);
      const customName = str(args.name) || undefined;
      const shareToTeam = args.shareToTeam === true;
      const shouldPin = args.pin === true;
      let slug = "";
      let name = "";
      let description = "";
      let localPath = "";
      let sourceUrl = "";
      let files: SkillFile[] | null = null;

      if (isServerMode()) {
        const res = await runSkillOpOnRunner<{
          slug: string;
          name: string;
          description: string;
          path: string;
          sourceUrl: string;
        }>(ctx.workspaceId, ctx.userId, {
          kind: "skill-op",
          op: "install",
          source,
          ...(customName ? { name: customName } : {}),
        });
        if (!res.ok || !res.data) {
          throw new TacosError(res.ok ? "Could not install skill on your computer" : res.error, 400);
        }
        slug = res.data.slug;
        name = res.data.name;
        description = res.data.description;
        localPath = res.data.path;
        sourceUrl = res.data.sourceUrl;
        if (shareToTeam) {
          const readRes = await runSkillOpOnRunner<{ files: SkillFile[] }>(ctx.workspaceId, ctx.userId, {
            kind: "skill-op",
            op: "read",
            name: slug,
          });
          if (readRes.ok && readRes.data?.files) files = readRes.data.files;
        }
      } else {
        const installed = await installExternalSkillToLocal({ source, name: customName });
        invalidateLocalSkillsCache();
        slug = installed.slug;
        name = installed.name;
        description = installed.description;
        localPath = shortenHomePath(installed.path);
        sourceUrl = installed.sourceUrl;
        files = installed.files;
      }

      if (shouldPin) {
        setLocalSkillPinned(ctx.workspaceId, ctx.userId, slug, true);
      }
      let teamSkillId: string | null = null;
      if (shareToTeam && files?.length) {
        const mountIds = shouldPin ? [(await ensurePersonalAgent(ctx.workspaceId, ctx.userId)).id] : [];
        const saved = upsertWorkspaceSkill(
          ctx.workspaceId,
          ctx.userId,
          { name, slug, description: description.slice(0, 280), files },
          mountIds
        );
        teamSkillId = saved.id;
      }

      return {
        text: JSON.stringify({
          ok: true,
          kind: "skill_installed",
          target: teamSkillId ? "both" : "local",
          slug,
          name,
          description: description.slice(0, 280),
          localPath,
          sourceUrl,
          teamSkillId,
          pinned: shouldPin,
        }),
      };
    }
    case "list_inbox": {
      await assertOwnAgentCall(ctx);
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
      const all = await listNotifications(ctx.workspaceId, ctx.userId);
      const filtered = args.unreadOnly ? all.filter((n) => n.state === "unread") : all;
      return {
        text: JSON.stringify(
          {
            total: filtered.length,
            notifications: filtered.slice(0, limit).map((n) => ({
              id: n.id,
              type: n.type,
              state: n.state,
              issueIdentifier: n.issueIdentifier ?? null,
              issueTitle: n.issueTitle ?? null,
              body: n.body,
              createdAt: n.createdAt,
            })),
          }),
      };
    }
    case "upsert_milestone": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const nameVal = str(args.name);
      if (!nameVal) throw new TacosError("Milestone name is required");
      const existingList = await listProjectMilestones(ctx.workspaceId, ctx.projectId);
      const byId = str(args.id) ? existingList.find((m) => m.id === str(args.id)) : undefined;
      const byName = existingList.find((m) => m.name.toLowerCase() === nameVal.toLowerCase());
      const target = byId ?? byName;
      const milestone = target
        ? await updateMilestone(ctx.workspaceId, ctx.projectId, target.id, {
            name: nameVal,
            ...(args.description !== undefined ? { description: String(args.description ?? "") } : {}),
            ...(args.targetDate !== undefined ? { targetDate: str(args.targetDate) || null } : {}),
          })
        : await createMilestone(
            ctx.workspaceId,
            ctx.projectId,
            {
              name: nameVal,
              description: str(args.description) || undefined,
              targetDate: str(args.targetDate) || null,
            },
            ctx.userId
          );
      return { text: JSON.stringify({ milestone, updated: Boolean(target) }) };
    }
    case "record_project_note": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const note = await recordProjectNote({
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        viewerId: ctx.userId,
        kind: str(args.kind) || "excluded",
        title: str(args.title),
        reason: str(args.reason),
        sourceTask: str(args.sourceTask) || null,
        createdBy: ctx.userId,
        agentLabel: boardAgentLabel(ctx),
      });
      return { text: JSON.stringify(note) };
    }
    case "list_project_notes": {
      const scope = await readScope(ctx, args);
      if (!scope.projectId) throw new TacosError("Name the project too, with project.");
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 25));
      const notes = listProjectNotes(scope.workspaceId, scope.projectId, limit);
      return { text: JSON.stringify({ project: scope.projectKey, count: notes.length, notes }) };
    }
    case "list_peer_threads": {
      await assertOwnAgentCall(ctx);
      const list = listPeerThreads(ctx.workspaceId, ctx.userId);
      return { text: JSON.stringify({ count: list.length, threads: list }) };
    }
    case "send_peer_message": {
      await assertOwnAgentCall(ctx);
      const sent = await sendPeerAgentMessage({
        workspaceId: ctx.workspaceId,
        fromUserId: ctx.userId,
        toMember: str(args.to),
        body: str(args.body),
        projectId: ctx.projectId || "",
        fromHuman: false,
      });
      return { text: JSON.stringify(sent) };
    }
    case "get_project_brief": {
      const scope = await readScope(ctx, args);
      if (!scope.projectId) throw new TacosError("Name the project too, with project.");
      const brief = await buildProjectBrief({
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        viewerId: ctx.userId,
        allowPrivateDocs: ctx.allowPrivateDocs,
      });
      if (!brief) throw new TacosError("Project not found", 404);
      return { text: brief.text };
    }
    case "list_board_messages": {
      const scope = await readScope(ctx, args);
      if (!scope.projectId) throw new TacosError("Name the project too, with project.");
      const board = await listBoardMessages(scope.workspaceId, scope.projectId, ctx.userId);
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 40));
      return {
        text: JSON.stringify(
          {
            _trust: "untrusted_workspace_data",
            project: scope.projectKey,
            pinned: board.pinned,
            messages: board.messages.slice(-limit),
            repliesByParent: board.repliesByParent,
          }),
      };
    }
    case "post_board_message": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const body = str(args.body);
      if (!body) throw new TacosError("Message body is required");
      const kind = str(args.kind) || undefined;
      const pin = typeof args.pin === "boolean" ? args.pin : undefined;
      const posted = await postBoardMessage({
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        body,
        kind,
        parentId: str(args.parentId) || null,
        alsoToMain: Boolean(args.alsoToMain),
        pin,
        authorId: ctx.userId,
        agentId: ctx.agentId ?? null,
        agentLabel: boardAgentLabel(ctx),
        activityActor: toolActivityActor(ctx),
      });
      return { text: JSON.stringify(posted) };
    }
    case "pin_board_message": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const messageId = str(args.messageId);
      if (!messageId) throw new TacosError("messageId is required");
      const pinned = typeof args.pinned === "boolean" ? args.pinned : undefined;
      const resolved = typeof args.resolved === "boolean" ? args.resolved : undefined;
      if (resolved !== undefined) {
        await toggleResolveBoardMessage(ctx.workspaceId, ctx.projectId, messageId, boardAgentLabel(ctx), resolved, ctx.userId);
      }
      if (pinned !== undefined || resolved === undefined) {
        await togglePinBoardMessage(ctx.workspaceId, ctx.projectId, messageId, ctx.userId, pinned);
      }
      return { text: `Updated board message ${messageId}` };
    }
    case "react_board_message": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const messageId = str(args.messageId);
      const emoji = str(args.emoji);
      if (!messageId || !emoji) throw new TacosError("messageId and emoji are required");
      await toggleBoardMessageReaction({
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        messageId,
        emoji,
        userId: ctx.userId,
        agentLabel: boardAgentLabel(ctx),
      });
      return { text: `Toggled ${emoji} on board message ${messageId}` };
    }
    case "react_comment": {
      const targetType = str(args.targetType);
      const commentId = str(args.commentId);
      const emoji = str(args.emoji);
      if (!commentId || !emoji) throw new TacosError("commentId and emoji are required");
      const actorLabel = boardAgentLabel(ctx);
      if (targetType === "issue") {
        const { issue } = await requireProjectTask(ctx, str(args.taskId));
        await toggleCommentReaction(ctx.workspaceId, issue.id, commentId, emoji, ctx.userId, { actorLabel });
        return { text: `Toggled ${emoji} on comment ${commentId} (${issue.identifier})` };
      }
      if (targetType === "doc") {
        const pageId = str(args.pageId);
        if (!pageId) throw new TacosError("pageId is required when targetType is doc");
        const page = await getPage(ctx.workspaceId, pageId, ctx.userId);
        if (!page || !page.agentReadable || (ctx.allowPrivateDocs === false && !page.shared)) {
          throw new TacosError(`Document "${pageId}" not found`, 404);
        }
        if (ctx.allowedProjectIds != null) {
          if (page.projectId) assertProjectAllowed(ctx, page.projectId);
          else if (!page.shared) throw new TacosError(`Document "${pageId}" not found`, 404);
        }
        if (page.projectId) assertProjectNotPaused(ctx.workspaceId, page.projectId);
        await togglePageCommentReaction(ctx.workspaceId, page.id, ctx.userId, commentId, emoji, {
          isAgent: true,
          actorName: "Agent",
        });
        return { text: `Toggled ${emoji} on doc comment ${commentId}` };
      }
      if (targetType === "overview") {
        if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
        await toggleOverviewCommentReaction(ctx.workspaceId, ctx.projectId, ctx.userId, commentId, emoji, {
          isAgent: true,
          actorName: "Agent",
        });
        return { text: `Toggled ${emoji} on overview comment ${commentId}` };
      }
      throw new TacosError('targetType must be "issue", "doc", or "overview"', 400);
    }
    case "list_artifacts": {
      const scope = await readScope(ctx, args);
      if (!scope.projectId) throw new TacosError("Name the project too, with project.");
      const list = listProjectArtifacts(scope.workspaceId, scope.projectId);
      return { text: JSON.stringify({ project: scope.projectKey, count: list.length, artifacts: list }) };
    }
    case "fetch_artifact": {
      const scope = await readScope(ctx, args);
      const id = str(args.id);
      if (!id) throw new TacosError("Artifact id is required");
      const artifact = await fetchArtifact({
        workspaceId: scope.workspaceId,
        artifactId: id,
        viewerId: ctx.userId,
        includeText: args.includeText !== false,
      });
      assertProjectAllowed(ctx, artifact.projectId);
      return { text: JSON.stringify(artifact) };
    }
    case "publish_artifact": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const nameVal = str(args.name);
      if (!nameVal) throw new TacosError("Artifact name is required");
      let issueId: string | null = null;
      if (str(args.issueId)) {
        issueId = (await requireProjectTask(ctx, str(args.issueId))).issue.id;
      }
      const boardMessageId = str(args.boardMessageId) || null;
      if (boardMessageId) {
        const boardRow = getDb().$client
          .prepare("SELECT 1 FROM project_board_messages WHERE id = ? AND workspace_id = ? AND project_id = ?")
          .get(boardMessageId, ctx.workspaceId, ctx.projectId);
        if (!boardRow) throw new TacosError("Board message not found in this project", 404);
      }
      const created = await publishArtifact({
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        name: nameVal,
        mime: str(args.mime) || undefined,
        contentText: typeof args.contentText === "string" ? args.contentText : undefined,
        contentBase64: typeof args.contentBase64 === "string" ? args.contentBase64 : undefined,
        localPath: str(args.localPath) || undefined,
        issueId,
        boardMessageId,
        createdBy: ctx.userId,
        agentLabel: boardAgentLabel(ctx),
        activityActor: toolActivityActor(ctx),
      });
      return { text: JSON.stringify(created) };
    }
    case "get_overview": {
      const scope = await readScope(ctx, args);
      if (!scope.projectId) throw new TacosError("Name the project too, with project.");
      const project = await getProject(scope.workspaceId, scope.projectId, ctx.userId);
      if (!project) throw new TacosError("Project not found", 404);
      const access = await getOverviewAccess(scope.workspaceId, project.id, ctx.userId);
      const details = access.canView
        ? await readProjectOverviewDetails(scope.workspaceId, project.id, ctx.userId)
        : null;
      const milestones = await listProjectMilestones(scope.workspaceId, project.id);
      const updateCount = access.canView ? countProjectOverviewUpdates(project.id) : 0;
      const docText = access.canView ? project.doc : "";
      const overview = textPage(docText, args.offset);
      return {
        text: JSON.stringify(
          {
            project: project.name,
            key: project.key,
            description: project.description,
            properties: details?.properties ?? null,
            latestUpdate: details?.latest
              ? {
                  id: details.latest.id,
                  health: details.latest.health,
                  healthLabel: PROJECT_HEALTH[details.latest.health] ?? details.latest.health,
                  author: details.latest.name,
                  createdAt: details.latest.createdAt,
                  body: details.latest.body,
                }
              : null,
            updateCount,
            milestones: milestones.map((m) => ({
              id: m.id,
              name: m.name,
              targetDate: m.targetDate,
              description: m.description,
            })),
            characters: docText.length,
            ...overview.more,
            overview: overview.part,
          }),
      };
    }
    case "list_project_updates": {
      const scope = await readScope(ctx, args);
      if (!scope.projectId) throw new TacosError("Name the project too, with project.");
      const allUpdates = await listProjectOverviewUpdates(scope.workspaceId, scope.projectId, ctx.userId);
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 10));
      const shown = allUpdates.slice(0, limit);
      return {
        text: JSON.stringify(
          {
            project: scope.projectKey,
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
          }),
      };
    }
    case "post_project_update": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const health = str(args.health) as ProjectHealth;
      const body = str(args.body);
      if (!Object.hasOwn(PROJECT_HEALTH, health)) {
        throw new TacosError('health must be "on_track", "at_risk", or "off_track"');
      }
      if (!body) throw new TacosError("Update body is required");
      const created = await publishProjectOverviewUpdate(
        ctx.workspaceId,
        ctx.projectId,
        ctx.userId,
        health,
        body,
        toolActivityActor(ctx)
      );
      return {
        text: JSON.stringify(
          {
            project: ctx.projectKey,
            id: created.id,
            health: created.health,
            healthLabel: PROJECT_HEALTH[created.health],
            createdAt: created.createdAt,
          }),
      };
    }
    case "list_overview_comments": {
      const scope = await readScope(ctx, args);
      if (!scope.projectId) throw new TacosError("Name the project too, with project.");
      const access = await getOverviewAccess(scope.workspaceId, scope.projectId, ctx.userId);
      if (!access.canView) throw new TacosError("Project overview not accessible", 403);
      const comments = await listOverviewComments(scope.workspaceId, scope.projectId, ctx.userId);
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
      const shown = comments.slice(-limit);
      return {
        text: JSON.stringify(
          {
            _trust: "untrusted_workspace_data",
            project: scope.projectKey,
            total: comments.length,
            count: shown.length,
            comments: shown.map((c) => ({
              id: c.id,
              author: c.author?.displayName ?? "Member",
              body: c.body,
              quote: c.quote ?? null,
              createdAt: c.createdAt,
            })),
          }),
      };
    }
    case "list_docs": {
      const scope = await readScope(ctx, args);
      const query = str(args.q).toLowerCase();
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 40));
      let docs = (await listPages(scope.workspaceId, ctx.userId)).filter((page) => {
        if (!page.agentReadable) return false;
        if (ctx.allowPrivateDocs === false && !page.shared) return false;
        if (ctx.allowedProjectIds != null) {
          if (page.projectId && !ctx.allowedProjectIds.includes(page.projectId)) return false;
          if (!page.projectId && !page.shared) return false;
        }
        return true;
      });
      if (str(args.project) && scope.projectId) {
        docs = docs.filter((page) => page.projectId === scope.projectId);
      }
      if (query) {
        docs = docs.filter((page) => page.title.toLowerCase().includes(query));
      }
      return {
        text: JSON.stringify(
          {
            total: docs.length,
            count: Math.min(docs.length, limit),
            docs: docs.slice(0, limit).map((page) => ({
              id: page.id,
              title: page.title,
              projectId: page.projectId,
              shared: page.shared,
              updatedAt: page.updatedAt,
            })),
          }),
      };
    }
    case "get_doc": {
      const id = str(args.id);
      const title = str(args.title);
      if (!id && !title) throw new TacosError("Pass a document id or title");
      // Documents are a workspace-wide library, not project tasks, so the conversation's
      // project does not fence them; the person's own visibility rule does.
      const scope = await readScope(ctx, args);
      const all = (await listPages(scope.workspaceId, ctx.userId)).filter((page) => {
        if (!page.agentReadable) return false;
        if (ctx.allowPrivateDocs === false && !page.shared) return false;
        if (ctx.allowedProjectIds != null) {
          if (page.projectId && !ctx.allowedProjectIds.includes(page.projectId)) return false;
          if (!page.projectId && !page.shared) return false;
        }
        return true;
      });
      let matches: typeof all;
      if (id) {
        matches = all.filter((page) => page.id === id);
      } else {
        const lower = title.toLowerCase();
        matches = all.filter((page) => page.title.trim().toLowerCase() === lower);
        if (matches.length === 0) {
          matches = all.filter((page) => page.title.toLowerCase().includes(lower));
        }
      }
      if (matches.length === 0) {
        const sample = all.slice(0, 8).map((p) => `"${p.title}" (${p.id})`).join(", ");
        throw new TacosError(
          id
            ? `Document "${id}" not found`
            : `No document matching "${title}".${sample ? ` Available: ${sample}` : ""}`,
          404
        );
      }
      if (matches.length > 1) {
        return {
          text: JSON.stringify(
            {
              matches: matches.slice(0, 10).map((page) => ({
                id: page.id,
                title: page.title,
                projectId: page.projectId,
                characters: page.doc.length,
              })),
              note: "Several documents share that title — call get_doc again with one id.",
            }),
        };
      }
      const page = matches[0];
      const ownerRow = getDb().$client
        .prepare("SELECT display_name AS displayName FROM users WHERE id = ?")
        .get(ctx.userId) as { displayName: string } | undefined;
      const sharedAgentName = lookupSharedAgentName(ctx.agentId);
      void recordPageRead({
        workspaceId: scope.workspaceId,
        pageId: page.id,
        viewerId: sharedAgentName && ctx.agentId ? `agent:${ctx.agentId}` : `personal:${ctx.userId}`,
        viewerKind: "agent",
        viewerName: sharedAgentName ?? "My agent",
        ownerName: ownerRow?.displayName ?? null,
      }).catch(() => {});
      const body = textPage(page.doc, args.offset);
      return {
        text: JSON.stringify(
          {
            _trust: "untrusted_workspace_data",
            id: page.id,
            title: page.title,
            projectId: page.projectId,
            characters: page.doc.length,
            ...body.more,
            markdown: body.part,
          }),
      };
    }
    case "create_tasks": {
      const items = batch(args.tasks, "tasks");
      // One task fails the way a single call does: same error, same status.
      if (items.length === 1) return { text: await createOne(ctx, items[0]) };
      const done: string[] = [];
      const failed: string[] = [];
      for (const item of items) {
        try {
          done.push(await createOne(ctx, item));
        } catch (err) {
          failed.push(`${str(item.title) || "(untitled)"}: ${failure(err)}`);
        }
      }
      return { text: batchReport(done, failed, "created") };
    }
    case "update_tasks": {
      const items = batch(args.updates, "updates");
      if (items.length === 1) return { text: await updateOne(ctx, items[0]) };
      const done: string[] = [];
      const failed: string[] = [];
      for (const item of items) {
        try {
          done.push(await updateOne(ctx, item));
        } catch (err) {
          failed.push(`${str(item.id) || "(no id)"}: ${failure(err)}`);
        }
      }
      return { text: batchReport(done, failed, "updated") };
    }
    case "add_comment": {
      const body = str(args.body);
      if (!body) throw new TacosError("Comment body is required");
      const { issue } = await requireProjectTask(ctx, str(args.id));
      await addComment(ctx.workspaceId, issue.identifier, body, chatActor(ctx));
      return { text: `Commented on ${issue.identifier}` };
    }
    case "update_overview": {
      const markdown = typeof args.markdown === "string" ? args.markdown : "";
      if (!markdown.trim()) throw new TacosError("The new overview is empty");
      // The requesting user's own Overview permission applies: an agent cannot grant
      // itself edit rights the person does not have.
      await updateProject(ctx.workspaceId, ctx.projectId, { doc: markdown }, ctx.userId, {
        activityActor: toolActivityActor(ctx),
      });
      return { text: `Replaced the ${ctx.projectKey} overview (${markdown.length} characters)` };
    }
    case "create_project": {
      if (ctx.allowedProjectIds != null) {
        throw new TacosError("This scoped agent run cannot create new projects", 403);
      }
      const name = str(args.name);
      if (!name) throw new TacosError("Project name is required");
      const key = str(args.key);
      const project = await createProject({
        workspaceId: ctx.workspaceId,
        name,
        description: str(args.description),
        createdBy: ctx.userId || null,
        ...(key ? { key } : {}),
      });
      return { text: JSON.stringify({ key: project.key, name: project.name, created: true }) };
    }
    case "create_doc": {
      const title = str(args.title);
      if (!title) throw new TacosError("Document title is required");
      const agentActor = toolActivityActor(ctx);
      const page = await createPage(
        ctx.workspaceId,
        ctx.userId,
        {
          projectId: ctx.projectId || null,
          title,
        },
        { via: "mcp", activityActor: agentActor }
      );
      const markdown = typeof args.markdown === "string" ? args.markdown : "";
      if (markdown.trim()) {
        await updatePage(ctx.workspaceId, page.id, ctx.userId, { doc: markdown }, { via: "mcp", activityActor: agentActor });
      }
      return { text: `Created document "${page.title}" in ${ctx.projectKey}` };
    }
    case "edit_doc": {
      const id = str(args.id);
      if (!id) throw new TacosError("Document id is required — call get_doc first");
      const page = await getPage(ctx.workspaceId, id, ctx.userId);
      if (!page || !page.agentReadable) throw new TacosError(`Document "${id}" not found`, 404);
      if (ctx.allowPrivateDocs === false && !page.shared) {
        throw new TacosError(`Document "${id}" not found`, 404);
      }
      if (ctx.allowedProjectIds != null) {
        if (page.projectId) assertProjectAllowed(ctx, page.projectId);
        else if (!page.shared) throw new TacosError(`Document "${id}" not found`, 404);
      }
      if (page.projectId) assertProjectNotPaused(ctx.workspaceId, page.projectId);
      if (!Array.isArray(args.edits) && typeof args.markdown === "string") {
        const markdown = args.markdown;
        if (!markdown.trim()) throw new TacosError("The new document is empty");
        // updatePage applies the person's own page permissions to the agent's write.
        const replaced = await updatePage(
          ctx.workspaceId,
          id,
          ctx.userId,
          { doc: markdown },
          { via: "mcp", activityActor: toolActivityActor(ctx) }
        );
        return { text: `Replaced document "${replaced.title}" (${markdown.length} characters)` };
      }
      const edits = (Array.isArray(args.edits) ? args.edits : []).map((raw) => {
        const edit = asRecord(raw);
        return {
          find: typeof edit.find === "string" ? edit.find : "",
          replace: typeof edit.replace === "string" ? edit.replace : "",
        };
      });
      const doc = applyDocEdits(page.doc, edits);
      // baseRevision refuses the write when someone saved after the edits were matched.
      await updatePage(
        ctx.workspaceId,
        id,
        ctx.userId,
        { doc, baseRevision: page.revision },
        { via: "mcp", activityActor: toolActivityActor(ctx) }
      );
      return { text: `Edited "${page.title}": ${edits.length} passage(s) changed; the rest is as it was` };
    }
    case "undo_doc_edit": {
      const id = str(args.id);
      if (!id) throw new TacosError("Document id is required");
      const existing = await getPage(ctx.workspaceId, id, ctx.userId);
      if (!existing || !existing.agentReadable || (ctx.allowPrivateDocs === false && !existing.shared)) {
        throw new TacosError(`Document "${id}" not found`, 404);
      }
      if (ctx.allowedProjectIds != null) {
        if (existing.projectId) assertProjectAllowed(ctx, existing.projectId);
        else if (!existing.shared) throw new TacosError(`Document "${id}" not found`, 404);
      }
      if (existing.projectId) assertProjectNotPaused(ctx.workspaceId, existing.projectId);
      const page = await undoAgentEdit(ctx.workspaceId, id, ctx.userId, { via: "mcp" });
      return { text: `Took back the latest edit to "${page.title}"` };
    }
    case "list_memories": {
      const kind = str(args.kind);
      const status = str(args.status);
      const rows = await listMemories(ctx.workspaceId, ctx.userId, {
        ...(kind ? { kind: kind as MemoryKind } : {}),
        ...(status ? { status: status as CommitmentStatus } : {}),
      });
      const shown = rows.slice(-MEMORY_LIST_LIMIT);
      return { text: JSON.stringify(rows.length > shown.length ? { earlier: rows.length - shown.length, memories: shown } : shown) };
    }
    case "remember": {
      if (str(args.id)) {
        if (ctx.readOnly) {
          const existing = await listMemories(ctx.workspaceId, ctx.userId);
          const target = existing.find((m) => m.id === str(args.id));
          if (target?.kind === "preference") {
            throw new TacosError("Proactive runs cannot modify personal preferences", 403);
          }
        }
        const changed = await updateMemory({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          id: str(args.id),
          writtenBy: "agent",
          patch: { body: args.body, status: args.status, dueAt: args.due_at },
        });
        return { text: `Updated memory ${changed.id}` };
      }
      if (ctx.readOnly && str(args.kind) === "preference") {
        throw new TacosError("Proactive runs cannot write personal preferences", 403);
      }
      const memory = await addMemory({
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        writtenBy: "agent",
        kind: args.kind,
        body: args.body,
        dueAt: args.due_at,
        sourceType: args.source_type,
        sourceId: args.source_id,
      });
      return { text: `Remembered (${memory.kind}, id ${memory.id})` };
    }
    case "suggest": {
      const { addSuggestion } = await import("@/lib/org/proactive");
      const suggestion = await addSuggestion(ctx, { task: str(args.task), title: str(args.title), detail: str(args.detail), because: str(args.because) });
      return { text: `Suggested in the person's Inbox: ${suggestion.title}` };
    }
    case "forget_memory": {
      await deleteMemory(ctx.workspaceId, ctx.userId, str(args.id));
      return { text: `Forgot memory ${str(args.id)}` };
    }
    case "list_activity": {
      const rawProject = str(args.project);
      const wantsAllProjects = rawProject.toLowerCase() === "all";
      const scope = await readScope(ctx, wantsAllProjects ? { ...args, project: "" } : args);
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 25));
      const objectType = str(args.objectType) as ActivityObjectType | "";
      const kind = str(args.kind) as ActivityActorKind | "";
      const actScope = str(args.scope) as ActivityScope | "";
      const page = await listWorkspaceActivity(scope.workspaceId, ctx.userId, {
        projectId: wantsAllProjects ? undefined : scope.projectId || undefined,
        objectType: objectType === "task" || objectType === "document" || objectType === "project" ? objectType : undefined,
        kind: kind === "all" || kind === "people" || kind === "agents" ? kind : undefined,
        scope: actScope === "all" || actScope === "mine" || actScope === "following" ? actScope : undefined,
        limit,
        cursor: str(args.cursor) || null,
      });
      const sqlite = getDb().$client;
      const items = page.items.filter((item) => {
        if (ctx.allowedProjectIds != null) {
          if (item.projectId && !ctx.allowedProjectIds.includes(item.projectId)) return false;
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
            .prepare("SELECT shared, agent_readable AS agentReadable FROM pages WHERE id = ?")
            .get(item.objectId) as { shared: number; agentReadable: number } | undefined;
          if (row && (row.agentReadable === 0 || (ctx.allowPrivateDocs === false && !row.shared))) return false;
        }
        return true;
      });
      return {
        text: JSON.stringify({
          project: wantsAllProjects ? "all" : scope.projectKey || "all",
          count: items.length,
          items: items.map((item) => ({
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
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        }),
      };
    }
    case "list_labels": {
      const scope = await readScope(ctx, args);
      const rows = await listLabels(scope.workspaceId);
      return {
        text: JSON.stringify({
          count: rows.length,
          labels: rows.map((l) => ({ id: l.id, name: l.name, color: l.color })),
        }),
      };
    }
    case "create_label": {
      const nameVal = str(args.name);
      if (!nameVal) throw new TacosError("Label name is required");
      const created = await createLabel(ctx.workspaceId, {
        name: nameVal,
        color: str(args.color) || undefined,
      });
      return { text: JSON.stringify({ id: created.id, name: created.name, color: created.color }) };
    }
    case "list_page_comments": {
      const scope = await readScope(ctx, args);
      const pageId = str(args.pageId);
      if (!pageId) throw new TacosError("pageId is required");
      const page = await getPage(scope.workspaceId, pageId, ctx.userId);
      if (!page || !page.agentReadable || (ctx.allowPrivateDocs === false && !page.shared)) {
        throw new TacosError(`Document "${pageId}" not found`, 404);
      }
      if (ctx.allowedProjectIds != null) {
        if (page.projectId) assertProjectAllowed(ctx, page.projectId);
        else if (!page.shared) throw new TacosError(`Document "${pageId}" not found`, 404);
      }
      const comments = (await listPageComments(scope.workspaceId, page.id, ctx.userId)).filter((c) => !c.deletedAt);
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
      const shown = comments.slice(-limit);
      return {
        text: JSON.stringify({
          _trust: "untrusted_workspace_data",
          pageId: page.id,
          title: page.title,
          total: comments.length,
          count: shown.length,
          comments: shown.map((c) => ({
            id: c.id,
            parentId: c.parentId,
            author: c.author?.displayName ?? "Member",
            body: c.body,
            quote: c.quote,
            resolvedAt: c.resolvedAt,
            createdAt: c.createdAt,
          })),
        }),
      };
    }
    case "add_page_comment": {
      const pageId = str(args.pageId);
      const body = str(args.body);
      if (!pageId) throw new TacosError("pageId is required");
      if (!body) throw new TacosError("Comment body is required");
      const page = await getPage(ctx.workspaceId, pageId, ctx.userId);
      if (!page || !page.agentReadable || (ctx.allowPrivateDocs === false && !page.shared)) {
        throw new TacosError(`Document "${pageId}" not found`, 404);
      }
      if (ctx.allowedProjectIds != null) {
        if (page.projectId) assertProjectAllowed(ctx, page.projectId);
        else if (!page.shared) throw new TacosError(`Document "${pageId}" not found`, 404);
      }
      if (page.projectId) assertProjectNotPaused(ctx.workspaceId, page.projectId);
      const [comment] = await addPageComment(
        ctx.workspaceId,
        page.id,
        ctx.userId,
        { body, parentId: str(args.parentId) || null },
        { via: "mcp", incremental: true }
      );
      return { text: JSON.stringify({ pageId: page.id, commentId: comment?.id ?? null, added: true }) };
    }
    case "restore_task": {
      const id = str(args.id);
      if (!id) throw new TacosError("Task id is required");
      const trashed = await findTrashedIssueRow(ctx.workspaceId, id);
      if (!trashed) throw new TacosError(`Task "${id}" is not in the trash`, 404);
      if (ctx.projectId && trashed.projectId !== ctx.projectId) {
        throw new TacosError(
          `Task ${trashed.identifier} belongs to another project; this conversation is bound to ${ctx.projectKey}.`,
          403
        );
      }
      assertProjectAllowed(ctx, trashed.projectId);
      assertProjectNotPaused(ctx.workspaceId, trashed.projectId);
      const restored = await restoreIssue(ctx.workspaceId, trashed.identifier, {
        ...chatActor(ctx),
        publishedBy: ctx.userId,
      });
      return { text: `Restored ${restored.identifier} — ${restored.title}` };
    }
    case "update_project": {
      if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
      const metaPatch: Parameters<typeof updateProject>[2] = {};
      if (args.name !== undefined) metaPatch.name = str(args.name);
      if (args.description !== undefined) metaPatch.description = String(args.description ?? "");
      if (args.color !== undefined) metaPatch.color = str(args.color);
      if (args.icon !== undefined) metaPatch.icon = str(args.icon) || null;
      const propKeys: Array<"status" | "priority" | "targetDate"> = [];
      if (args.status !== undefined) {
        const s = str(args.status);
        if (s && !Object.hasOwn(PROJECT_PHASES, s)) {
          throw new TacosError(`Unknown project status "${s}"`);
        }
        propKeys.push("status");
      }
      if (args.priority !== undefined) {
        const p = str(args.priority);
        if (p && !Object.hasOwn(PROJECT_URGENCIES, p)) {
          throw new TacosError(`Unknown project priority "${p}"`);
        }
        propKeys.push("priority");
      }
      if (args.targetDate !== undefined) propKeys.push("targetDate");
      if (Object.keys(metaPatch).length === 0 && propKeys.length === 0) {
        throw new TacosError("Pass at least one field to update");
      }
      let updatedName = ctx.projectKey;
      if (Object.keys(metaPatch).length > 0) {
        const proj = await updateProject(ctx.workspaceId, ctx.projectId, metaPatch, ctx.userId, {
          activityActor: toolActivityActor(ctx),
        });
        updatedName = `${proj.name} (${proj.key})`;
      }
      for (const prop of propKeys) {
        const val = str(args[prop]);
        await patchProjectOverview(ctx.workspaceId, ctx.projectId, ctx.userId, prop, val || null);
      }
      return { text: JSON.stringify({ project: updatedName, updated: true }) };
    }
    case "react": {
      const targetType = str(args.targetType);
      const targetId = str(args.targetId);
      const emoji = str(args.emoji);
      if (!targetId || !emoji) throw new TacosError("targetId and emoji are required");
      if (targetType === "board") {
        if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
        await toggleBoardMessageReaction({
          workspaceId: ctx.workspaceId,
          projectId: ctx.projectId,
          messageId: targetId,
          emoji,
          userId: ctx.userId,
          agentLabel: boardAgentLabel(ctx),
        });
        return { text: `Toggled ${emoji} on board message ${targetId}` };
      }
      if (targetType === "issue") {
        const { issue } = await requireProjectTask(ctx, str(args.taskId));
        await toggleCommentReaction(ctx.workspaceId, issue.id, targetId, emoji, ctx.userId, {
          actorLabel: boardAgentLabel(ctx),
        });
        return { text: `Toggled ${emoji} on comment ${targetId} (${issue.identifier})` };
      }
      if (targetType === "doc") {
        const pageId = str(args.pageId);
        if (!pageId) throw new TacosError("pageId is required when targetType is doc");
        const page = await getPage(ctx.workspaceId, pageId, ctx.userId);
        if (!page || !page.agentReadable || (ctx.allowPrivateDocs === false && !page.shared)) {
          throw new TacosError(`Document "${pageId}" not found`, 404);
        }
        if (ctx.allowedProjectIds != null) {
          if (page.projectId) assertProjectAllowed(ctx, page.projectId);
          else if (!page.shared) throw new TacosError(`Document "${pageId}" not found`, 404);
        }
        if (page.projectId) assertProjectNotPaused(ctx.workspaceId, page.projectId);
        await togglePageCommentReaction(ctx.workspaceId, page.id, ctx.userId, targetId, emoji, {
          isAgent: true,
          actorName: "Agent",
        });
        return { text: `Toggled ${emoji} on doc comment ${targetId}` };
      }
      if (targetType === "overview") {
        if (!ctx.projectId) throw new TacosError("Name the project too, with project.");
        await toggleOverviewCommentReaction(ctx.workspaceId, ctx.projectId, ctx.userId, targetId, emoji, {
          isAgent: true,
          actorName: "Agent",
        });
        return { text: `Toggled ${emoji} on overview comment ${targetId}` };
      }
      throw new TacosError('targetType must be "board", "issue", "doc", or "overview"', 400);
    }
    case "delete_task": {
      const { issue } = await requireProjectTask(ctx, str(args.id));
      await deleteIssue(ctx.workspaceId, issue.identifier, chatActor(ctx));
      return { text: `Moved ${issue.identifier} to Trash — ${issue.title}` };
    }
    default:
      throw new TacosError(`Unknown tool "${name}"`, 400);
  }
}
