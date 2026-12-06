import type { AgentToolSpec } from "@/lib/agent-tools";
import type { ToolRule } from "@/lib/org/tool-rules";

/**
 * H-P5-26: one approval policy for the TaCos MCP write path.
 * Every harness writes through /api/agent/tools, so this is the single gate.
 * - Read tools run.
 * - A proactive run (plan item 11) only reads: every other write is refused, except the
 *   person's memory and suggestions to their Inbox.
 * - Delete tools always confirm. Full access, Allow-turn and an Allow rule do not skip them.
 * - A personal agent's rule (plan item 10) comes before the approval mode: Deny refuses,
 *   Ask confirms even in Full, Allow runs even in Ask.
 * - Other write tools confirm on Ask, unless the tool or the turn is pre-approved.
 */
export type ToolPolicyGrant = {
  approval: "ask" | "auto" | "full";
  autoApproveTurn: boolean;
  autoApproveTools: string[];
  neverAutoApproveTools: string[];
  readOnly?: boolean;
};

export type ToolDecision = "run" | "confirm" | "deny";

export function decideToolApproval(
  spec: Pick<AgentToolSpec, "name" | "write" | "delete" | "memory" | "suggest">,
  grant: ToolPolicyGrant,
  rules: Record<string, ToolRule> = {},
): ToolDecision {
  // Suggestions exist only for proactive runs; anywhere else the agent just answers.
  if (spec.suggest) return grant.readOnly ? "run" : "deny";
  if (!spec.write) return "run";
  // Decision 16: the person's agent keeps its notes without asking; forgetting still asks.
  if (spec.memory && !spec.delete) return "run";
  if (grant.readOnly) return "deny";
  const rule = rules[spec.name];
  if (rule === "deny") return "deny";
  if (spec.delete || grant.neverAutoApproveTools.includes(spec.name)) return "confirm";
  if (rule === "ask") return "confirm";
  if (rule === "allow") return "run";
  if (grant.autoApproveTools.includes(spec.name) || grant.autoApproveTurn || grant.approval !== "ask") {
    return "run";
  }
  return "confirm";
}

/** What the agent reads when TaCos refuses a tool. */
export function deniedText(name: string, grant: { readOnly?: boolean }): string {
  return grant.readOnly
    ? `"${name}" is not allowed in a proactive run: it only reads. Suggest it instead; the person can let you do it.`
    : `Your person’s rules do not allow "${name}".`;
}
