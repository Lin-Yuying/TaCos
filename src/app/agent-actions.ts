"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import {
  answerHandoff,
  cancelHandoff,
  handoffPanel,
  handTaskToAgent,
  type HandoffPanel,
} from "@/lib/agent-handoff";
import {
  deleteAgentThread,
  forkAgentThreadFromMessage,
  renameAgentThread,
  setAgentThreadApproval,
  setAgentThreadEngine,
  setAgentThreadModel,
  setAgentThreadPinned,
  setAgentThreadProject,
  setAgentThreadUnread,
  setAgentThreadVisibility,
  startAgentThread,
  type AgentApproval,
  type AgentThread,
  type AgentVisibility,
  getSourceThread,
  listThreadTasks,
  startTaskChat,
  type SourceThread,
  type TaskChatStart,
  type ThreadTask,
} from "@/lib/agent-threads";
import type { ActionResult } from "./actions";
import {
  answerDelegation,
  cancelDelegation,
  delegateTask,
  delegationPanel,
  reviewDelegation,
  type DelegationPanel,
} from "@/lib/agent-delegation";
import {
  createAgent,
  deleteAgent,
  ensurePersonalAgent,
  listAgents,
  getAgentView,
  updateAgent,
  type AgentView,
} from "@/lib/workspace-agents";
import { getHarnessAdapter } from "@/lib/harness";
import type { SubscriptionInfo } from "@/lib/harness/types";
import { isServerMode } from "@/lib/server-mode";
import { setAgentManager } from "@/lib/org/managers";

function refresh(workspaceId: string) {
  revalidatePath(`/${workspaceId}/agent`, "page");
  revalidatePath(`/${workspaceId}/settings`, "page");
}

async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

export async function startAgentThreadAction(
  workspaceId: string,
  input: {
    projectId: string;
    visibility: AgentVisibility;
    engine: string;
    model?: string;
    effort?: string;
    approval?: AgentApproval;
    /** design-final p04/05: no memory in or out. */
    temporary?: boolean;
  }
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    // design-final p04/01: every chat on this page is with the person's own agent, so its rules apply.
    const { ensurePersonalAgent } = await import("@/lib/workspace-agents");
    const agent = await ensurePersonalAgent(workspaceId, user.id);
    const { asAgentApproval } = await import("@/lib/workspace-agents");
    const thread = await startAgentThread({ ...input, approval: input.approval ?? asAgentApproval(agent.approval), workspaceId, userId: user.id, agentId: agent.id });
    // Skip synchronous revalidatePath here: the client optimistically transitions straight
    // into the new conversation and syncs the route in the background while streaming.
    return thread;
  });
}

export async function renameAgentThreadAction(
  workspaceId: string,
  threadId: string,
  title: string
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await renameAgentThread(workspaceId, user.id, threadId, title);
    refresh(workspaceId);
    return thread;
  });
}

export async function setAgentThreadVisibilityAction(
  workspaceId: string,
  threadId: string,
  visibility: AgentVisibility
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await setAgentThreadVisibility(workspaceId, user.id, threadId, visibility);
    refresh(workspaceId);
    return thread;
  });
}


export async function setAgentThreadProjectAction(
  workspaceId: string,
  threadId: string,
  projectId: string
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await setAgentThreadProject(workspaceId, user.id, threadId, projectId);
    refresh(workspaceId);
    return thread;
  });
}


export async function setAgentThreadEngineAction(
  workspaceId: string,
  threadId: string,
  engine: string
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await setAgentThreadEngine(workspaceId, user.id, threadId, engine);
    refresh(workspaceId);
    return thread;
  });
}

/** H11: what the next turn on another harness will continue or start with. */
export async function previewHarnessSwitchAction(
  workspaceId: string,
  threadId: string,
  engine: string
): Promise<ActionResult<{ answering: string; resumed: boolean; missed: number; messages: number }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const { previewHarnessSwitch } = await import("@/lib/agent-threads");
    return previewHarnessSwitch(workspaceId, user.id, threadId, engine);
  });
}

export async function setAgentThreadModelAction(
  workspaceId: string,
  threadId: string,
  model: string,
  effort: string
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await setAgentThreadModel(workspaceId, user.id, threadId, model, effort);
    refresh(workspaceId);
    return thread;
  });
}

export async function setAgentThreadApprovalAction(
  workspaceId: string,
  threadId: string,
  approval: AgentApproval
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await setAgentThreadApproval(workspaceId, user.id, threadId, approval);
    refresh(workspaceId);
    return thread;
  });
}

export async function setAgentThreadPinnedAction(
  workspaceId: string,
  threadId: string,
  pinned: boolean
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await setAgentThreadPinned(workspaceId, user.id, threadId, pinned);
    refresh(workspaceId);
    return thread;
  });
}

export async function setAgentThreadUnreadAction(
  workspaceId: string,
  threadId: string,
  unread: boolean
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await setAgentThreadUnread(workspaceId, user.id, threadId, unread);
    refresh(workspaceId);
    return thread;
  });
}

export async function forkAgentThreadFromMessageAction(
  workspaceId: string,
  threadId: string,
  messageId: string
): Promise<ActionResult<AgentThread>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const thread = await forkAgentThreadFromMessage(workspaceId, user.id, threadId, messageId);
    refresh(workspaceId);
    return thread;
  });
}

export async function deleteAgentThreadAction(
  workspaceId: string,
  threadId: string
): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await deleteAgentThread(workspaceId, user.id, threadId);
    refresh(workspaceId);
    return { id: threadId };
  });
}

// H-COLLAB-07: the task panel names its source chat; the chat lists the tasks it published.
export async function getSourceThreadAction(
  workspaceId: string,
  threadId: string
): Promise<ActionResult<SourceThread | null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return getSourceThread(workspaceId, threadId, user.id);
  });
}

export async function listThreadTasksAction(
  workspaceId: string,
  threadId: string
): Promise<ActionResult<ThreadTask[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return listThreadTasks(workspaceId, threadId, user.id);
  });
}

// H-COLLAB-08: "用 Agent 推进" from the task panel.
export async function startTaskChatAction(
  workspaceId: string,
  issueId: string
): Promise<ActionResult<TaskChatStart>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const started = await startTaskChat(workspaceId, issueId, user.id);
    refresh(workspaceId);
    return started;
  });
}

// Hands a task to this person's own Agent, which runs on their computer whenever it is on.
export async function getHandoffAction(workspaceId: string, issueId: string): Promise<ActionResult<HandoffPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return handoffPanel(workspaceId, issueId, user.id);
  });
}

export async function handTaskToAgentAction(
  workspaceId: string,
  issueId: string,
  input: { harness: string; approval: string; note: string }
): Promise<ActionResult<HandoffPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await handTaskToAgent(workspaceId, issueId, user.id, input);
    refresh(workspaceId);
    return handoffPanel(workspaceId, issueId, user.id);
  });
}

export async function answerHandoffAction(
  workspaceId: string,
  issueId: string,
  runId: string,
  requestId: string,
  allow: boolean
): Promise<ActionResult<HandoffPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await answerHandoff(runId, requestId, user.id, allow);
    return handoffPanel(workspaceId, issueId, user.id);
  });
}

export async function cancelHandoffAction(
  workspaceId: string,
  issueId: string,
  runId: string
): Promise<ActionResult<HandoffPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await cancelHandoff(runId, user.id);
    return handoffPanel(workspaceId, issueId, user.id);
  });
}

export async function searchAgentThreadsAction(ws:string,query:string,offset=0){return run(async()=>{const {user}=await requireWorkspace(ws);const {searchAgentThreads}=await import("@/lib/agent-threads");return searchAgentThreads(ws,user.id,query,offset);});}

export async function loadAgentHistoryAction(ws:string,threadId:string,before:{createdAt:string;id:string}){return run(async()=>{const {user}=await requireWorkspace(ws);const {getAgentThreadPage}=await import("@/lib/agent-threads");return getAgentThreadPage(ws,user.id,threadId,before);});}
export async function loadAgentStepDetailAction(ws:string,threadId:string,id:string){return run(async()=>{const {user}=await requireWorkspace(ws);const {getAgentStepDetail}=await import("@/lib/agent-threads");return getAgentStepDetail(ws,user.id,threadId,id);});}

// --- #79 delegation --------------------------------------------------------

export async function getDelegationAction(workspaceId: string, issueId: string): Promise<ActionResult<DelegationPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return delegationPanel(workspaceId, issueId, user.id);
  });
}

export async function delegateTaskAction(
  workspaceId: string,
  issueId: string,
  input: { agentId: string; note?: string; approval?: string }
): Promise<ActionResult<DelegationPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const panel = await delegateTask({ workspaceId, issueId, userId: user.id, ...input });
    refresh(workspaceId);
    return panel;
  });
}

export async function reviewDelegationAction(
  workspaceId: string,
  issueId: string,
  action: "approve" | "request_changes" | "retry",
  note?: string
): Promise<ActionResult<DelegationPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const panel = await reviewDelegation({ workspaceId, issueId, userId: user.id, action, note });
    refresh(workspaceId);
    return panel;
  });
}

export async function answerDelegationAction(
  workspaceId: string,
  issueId: string,
  runId: string,
  requestId: string,
  allow: boolean
): Promise<ActionResult<DelegationPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return answerDelegation({ workspaceId, issueId, userId: user.id, runId, requestId, allow });
  });
}

export async function cancelDelegationAction(
  workspaceId: string,
  issueId: string
): Promise<ActionResult<DelegationPanel>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const panel = await cancelDelegation(workspaceId, issueId, user.id);
    refresh(workspaceId);
    return panel;
  });
}

// --- #79 agent identity and subscription -----------------------------------

export async function listAgentsAction(workspaceId: string): Promise<ActionResult<AgentView[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return listAgents(workspaceId, user.id);
  });
}

export async function ensurePersonalAgentAction(workspaceId: string): Promise<ActionResult<AgentView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return ensurePersonalAgent(workspaceId, user.id);
  });
}

export async function createAgentAction(
  workspaceId: string,
  input: {
    name: string;
    description?: string;
    source: string;
    engine?: string;
    model?: string;
    approval?: string;
    projectIds?: string[];
  }
): Promise<ActionResult<AgentView>> {
  return run(async () => {
    const { user, role } = await requireWorkspace(workspaceId);
    if (role !== "admin") throw new Error("Only a workspace admin can add a shared agent");
    const agent = await createAgent({ workspaceId, userId: user.id, ...input });
    refresh(workspaceId);
    return agent;
  });
}

export async function updateAgentAction(
  workspaceId: string,
  agentId: string,
  patch: {
    name?: string;
    description?: string;
    source?: string;
    engine?: string;
    model?: string;
    approval?: string;
    projectIds?: string[];
    enabled?: boolean;
  }
): Promise<ActionResult<AgentView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    // updateAgent allows the agent's manager or a workspace admin (design-final p19/05).
    const agent = await updateAgent({ workspaceId, userId: user.id, agentId, patch });
    refresh(workspaceId);
    return agent;
  });
}

export async function deleteAgentAction(workspaceId: string, agentId: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    // deleteAgent allows the agent's manager or a workspace admin.
    await deleteAgent(workspaceId, user.id, agentId);
    refresh(workspaceId);
    return { id: agentId };
  });
}

/** Choose new manager (design-final p23/09): the owner or a co-admin; a paused agent resumes. */
export async function setAgentManagerAction(workspaceId: string, agentId: string, managerId: string): Promise<ActionResult<AgentView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const before = await getAgentView(workspaceId, user.id, agentId);
    setAgentManager(workspaceId, user.id, agentId, managerId);
    if (before?.paused) {
      const { resumeWaitingRuns } = await import("@/lib/agent-delegation");
      await resumeWaitingRuns(agentId);
    }
    refresh(workspaceId);
    const agent = await getAgentView(workspaceId, user.id, agentId);
    if (!agent) throw new Error("Agent not found");
    return agent;
  });
}

export async function getHarnessSubscriptionAction(
  workspaceId: string,
  harnessId: string
): Promise<ActionResult<SubscriptionInfo>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    if (isServerMode()) {
      const { runnerViewFor } = await import("@/lib/runner/hub");
      const { capabilities } = await runnerViewFor(user.id);
      return (
        capabilities?.subscriptions?.[harnessId as never] ?? {
          source: "none",
          plan: null,
          windows: [],
          hint: "Open TaCos on your computer to read this harness's plan usage, or run its status command.",
          checkedAt: new Date().toISOString(),
        }
      );
    }
    const adapter = getHarnessAdapter(harnessId as never);
    if (!adapter?.subscription) {
      return {
        source: "none",
        plan: null,
        windows: [],
        hint: "This harness does not report plan usage. Check the CLI's own status command.",
        checkedAt: new Date().toISOString(),
      };
    }
    return adapter.subscription();
  });
}
