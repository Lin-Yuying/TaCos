import { getDb } from "@/db/client";
import { TacosError } from "@/lib/tacos-error";

/**
 * Plan item 10 (decision 10, design-final p16/04): the person sets Allow, Ask or Deny for groups
 * of their own agent's TaCos tools. A rule comes before the approval mode; deleting always asks,
 * reading always runs and the agent's notes about you never ask, whatever the rules say. A group
 * with no rule follows the approval mode, except "Comment and mention", which asks: it reaches
 * other people.
 */
export type ToolRule = "allow" | "ask" | "deny";
export type RuleGroupId = "tasks" | "docs" | "comments";

export const RULE_GROUPS: { id: RuleGroupId; tools: string[]; fallback: ToolRule | null }[] = [
  { id: "tasks", tools: ["create_task", "create_tasks", "update_task", "update_tasks", "claim_task"], fallback: null },
  { id: "docs", tools: ["create_doc", "edit_doc", "undo_doc_edit", "update_doc", "update_overview"], fallback: null },
  { id: "comments", tools: ["add_comment"], fallback: "ask" },
];

/** The groups the person cannot change: shown as "Always allowed", "Never asks", "Always asks". */
export const FIXED_GROUPS = {
  read: ["get_task", "search_workspace", "list_tasks", "list_projects", "list_workspaces", "get_overview", "get_doc", "list_memories"],
  memory: ["remember", "update_memory"],
  delete: ["delete_task", "forget_memory"],
} as const;

const sqlite = () => getDb().$client;

function parse(text: string | null | undefined): Partial<Record<RuleGroupId, ToolRule>> {
  try {
    const value = JSON.parse(text || "{}") as Record<string, unknown>;
    const out: Partial<Record<RuleGroupId, ToolRule>> = {};
    for (const group of RULE_GROUPS) {
      const rule = value[group.id];
      if (rule === "allow" || rule === "ask" || rule === "deny") out[group.id] = rule;
    }
    return out;
  } catch {
    return {};
  }
}

/** The rule each group has now: the one the person set, or its fallback, or null (follow the approval mode). */
export function agentRuleGroups(agentId: string): { id: RuleGroupId; tools: string[]; rule: ToolRule | null; set: boolean }[] {
  const row = sqlite().prepare("SELECT tool_rules FROM workspace_agents WHERE id = ?").get(agentId) as { tool_rules: string } | undefined;
  const rules = parse(row?.tool_rules);
  return RULE_GROUPS.map((group) => ({ id: group.id, tools: group.tools, rule: rules[group.id] ?? group.fallback, set: group.id in rules }));
}

/** Rules by tool name for a run in this thread: only a personal agent's thread has any. */
export function toolRulesForThread(threadId: string): Record<string, ToolRule> {
  const row = sqlite().prepare(`SELECT a.id, a.personal FROM agent_threads t JOIN workspace_agents a ON a.id = t.agent_id
    WHERE t.id = ? AND a.created_by = t.created_by`).get(threadId) as { id: string; personal: number } | undefined;
  if (!row || !row.personal) return {};
  const out: Record<string, ToolRule> = {};
  for (const group of agentRuleGroups(row.id)) {
    if (!group.rule) continue;
    for (const tool of group.tools) out[tool] = group.rule;
  }
  return out;
}

/** Only the person whose agent it is sets its rules. */
export function setToolRule(workspaceId: string, userId: string, agentId: string, group: RuleGroupId, rule: ToolRule): void {
  if (!RULE_GROUPS.some((one) => one.id === group)) throw new TacosError("Unknown rule group", 400);
  if (rule !== "allow" && rule !== "ask" && rule !== "deny") throw new TacosError("A rule is allow, ask or deny", 400);
  const row = sqlite().prepare("SELECT tool_rules, personal, created_by FROM workspace_agents WHERE id = ? AND workspace_id = ?").get(agentId, workspaceId) as
    { tool_rules: string; personal: number; created_by: string } | undefined;
  if (!row) throw new TacosError("Agent not found", 404);
  if (!row.personal || row.created_by !== userId) throw new TacosError("Only you set the rules of your own agent", 403);
  const rules = { ...parse(row.tool_rules), [group]: rule };
  sqlite().prepare("UPDATE workspace_agents SET tool_rules = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(rules), new Date().toISOString(), agentId);
}
