"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { ensurePersonalAgent } from "@/lib/workspace-agents";
import { agentRuleGroups, setToolRule, type RuleGroupId, type ToolRule } from "@/lib/org/tool-rules";
import { dismissSuggestion, letItDoIt, proactiveSettings, setProactiveSettings, type ProactiveSettings, type Suggestion } from "@/lib/org/proactive";
import { addInstruction, stopRun } from "@/lib/org/run-control";
import { updateAgent } from "@/lib/workspace-agents";
import { addMemory, deleteMemory, listMemories, updateMemory } from "@/lib/org/memories";
import { memoryRows, type MemoryRowView } from "@/lib/org/my-agent";
import { addPersonalAutomation, listPersonalAutomations, removePersonalAutomation, setPersonalAutomationEnabled, type PersonalAutomation } from "@/lib/org/personal-automations";
import { agentSkills, listSkills, setSkillOnAgent } from "@/lib/org/skills";
import { openOrCreatePeerThread } from "@/lib/org/peer-messaging";
import type { ActionResult } from "./actions";

/**
 * My agent (plan items 10–12; design-final p16/04–05, p04/02–03, p01/01): its rules, proactive
 * mode and suggestions, and stopping or steering its runs. The libraries check who may.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

function refresh(workspaceId: string) {
  revalidatePath(`/${workspaceId}`, "layout");
}

export type RuleGroupView = ReturnType<typeof agentRuleGroups>[number];

export async function myAgentRulesAction(workspaceId: string): Promise<ActionResult<RuleGroupView[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const agent = await ensurePersonalAgent(workspaceId, user.id);
    return agentRuleGroups(agent.id);
  });
}

export async function setMyAgentRuleAction(workspaceId: string, group: RuleGroupId, rule: ToolRule): Promise<ActionResult<RuleGroupView[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const agent = await ensurePersonalAgent(workspaceId, user.id);
    setToolRule(workspaceId, user.id, agent.id, group, rule);
    return agentRuleGroups(agent.id);
  });
}

export async function myProactiveAction(workspaceId: string): Promise<ActionResult<ProactiveSettings>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return proactiveSettings(workspaceId, user.id);
  });
}

export async function setMyProactiveAction(workspaceId: string, patch: Partial<ProactiveSettings>): Promise<ActionResult<ProactiveSettings>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const next = await setProactiveSettings(workspaceId, user.id, patch);
    refresh(workspaceId);
    return next;
  });
}

export async function dismissSuggestionAction(workspaceId: string, id: string): Promise<ActionResult<Suggestion>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const suggestion = dismissSuggestion(workspaceId, user.id, id);
    refresh(workspaceId);
    return suggestion;
  });
}

export async function letItDoItAction(workspaceId: string, id: string, change?: string): Promise<ActionResult<Suggestion>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const suggestion = await letItDoIt(workspaceId, user.id, id, change);
    refresh(workspaceId);
    return suggestion;
  });
}

export async function stopAgentRunAction(workspaceId: string, runId: string): Promise<ActionResult<string>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const status = await stopRun(workspaceId, user.id, runId);
    refresh(workspaceId);
    return status;
  });
}

export async function addRunInstructionAction(workspaceId: string, runId: string, text: string): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await addInstruction(workspaceId, user.id, runId, text);
    return null;
  });
}

/** design-final p04/04: Undo on "Remembered: …" forgets that one memory. Only your own. */
export async function forgetMemoryAction(workspaceId: string, id: string): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await deleteMemory(workspaceId, user.id, id);
    return null;
  });
}

/**
 * design-final p16/01–05: everything the My agent settings dialog shows. Every piece is the
 * signed-in person's own: memories are read with their id, so nobody else's ever comes back.
 */
export type MyAgentSkillRow = {
  id: string;
  slug: string;
  name: string;
  description: string;
  mounted: boolean;
  enabled: boolean;
};

export type MyAgentSettings = {
  agentId: string;
  name: string;
  engine: string;
  model: string;
  effort: string;
  approval: string;
  instructions: string;
  memories: MemoryRowView[];
  rules: RuleGroupView[];
  skills: MyAgentSkillRow[];
  proactive: ProactiveSettings;
  automations: PersonalAutomation[];
};

function myAgentSkillRows(workspaceId: string, agentId: string): MyAgentSkillRow[] {
  const all = listSkills(workspaceId);
  const mounted = new Map(agentSkills(agentId).map((m) => [m.id, m.enabled]));
  return all.map((skill) => ({
    id: skill.id,
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    mounted: mounted.has(skill.id),
    enabled: mounted.get(skill.id) === true,
  }));
}

export async function myAgentSettingsAction(workspaceId: string): Promise<ActionResult<MyAgentSettings>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const agent = await ensurePersonalAgent(workspaceId, user.id);
    return {
      agentId: agent.id,
      name: agent.name,
      engine: agent.source === "api" ? "api" : agent.engine,
      model: agent.model,
      effort: agent.effort,
      approval: agent.approval,
      instructions: agent.instructions,
      memories: memoryRows(workspaceId, await listMemories(workspaceId, user.id)),
      rules: agentRuleGroups(agent.id),
      skills: myAgentSkillRows(workspaceId, agent.id),
      proactive: proactiveSettings(workspaceId, user.id),
      automations: listPersonalAutomations(workspaceId, user.id),
    };
  });
}

export async function toggleMyAgentSkillAction(
  workspaceId: string,
  skillId: string,
  on: boolean
): Promise<ActionResult<MyAgentSkillRow[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const agent = await ensurePersonalAgent(workspaceId, user.id);
    setSkillOnAgent(workspaceId, user.id, agent.id, skillId, on);
    refresh(workspaceId);
    return myAgentSkillRows(workspaceId, agent.id);
  });
}

export async function updateMyAgentAction(
  workspaceId: string,
  patch: { name?: string; engine?: string; model?: string; effort?: string; approval?: string; instructions?: string },
): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const agent = await ensurePersonalAgent(workspaceId, user.id);
    const nextPatch =
      patch.engine !== undefined
        ? { ...patch, source: patch.engine === "api" ? "api" : "harness" }
        : patch;
    await updateAgent({ workspaceId, userId: user.id, agentId: agent.id, patch: nextPatch });
    refresh(workspaceId);
    return null;
  });
}

/** design-final p16/03: Add, and the "…" menu's Edit, Mark done and Forget. */
export async function addMemoryAction(workspaceId: string, input: { kind: string; body: string; dueAt?: string }): Promise<ActionResult<MemoryRowView[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await addMemory({ workspaceId, userId: user.id, writtenBy: "person", kind: input.kind, body: input.body, dueAt: input.dueAt });
    return memoryRows(workspaceId, await listMemories(workspaceId, user.id));
  });
}

export async function updateMemoryAction(workspaceId: string, id: string, patch: { body?: string; status?: string }): Promise<ActionResult<MemoryRowView[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await updateMemory({ workspaceId, userId: user.id, id, writtenBy: "person", patch });
    return memoryRows(workspaceId, await listMemories(workspaceId, user.id));
  });
}

/** design-final p16/05: personal automations. Each person reaches only their own. */
export async function setPersonalAutomationAction(workspaceId: string, id: string, enabled: boolean): Promise<ActionResult<PersonalAutomation[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return setPersonalAutomationEnabled(workspaceId, user.id, id, enabled);
  });
}

export async function addPersonalAutomationAction(workspaceId: string, input: { name: string; detail: string; at: string; days: number[] }): Promise<ActionResult<PersonalAutomation[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    addPersonalAutomation(workspaceId, user.id, input);
    return listPersonalAutomations(workspaceId, user.id);
  });
}

export async function removePersonalAutomationAction(workspaceId: string, id: string): Promise<ActionResult<PersonalAutomation[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return removePersonalAutomation(workspaceId, user.id, id);
  });
}

export async function openPeerThreadAction(workspaceId: string, toUserId: string, projectId = ""): Promise<ActionResult<{ threadId: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return openOrCreatePeerThread(workspaceId, user.id, toUserId, projectId);
  });
}
