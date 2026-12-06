import type { Issue } from "@/lib/issues";

/**
 * The task list's run column (design-final p02/01, p05/01): what the task's latest agent run is
 * doing, in a few words. `asks` means the viewer's My agent waits for their approval.
 */
export function taskRunLine(
  issue: Pick<Issue, "delegatedAgentId" | "delegatedAgentName" | "delegatedAgentPersonal" | "delegationStatus" | "squadLeaderId">,
  asks = false,
): string | null {
  const status = issue.delegationStatus;
  if (!issue.delegatedAgentId || !status) return null;
  const mine = issue.delegatedAgentPersonal;
  const active = status === "running" || status === "queued";
  if (asks && active) return mine ? "My agent · asks" : `${issue.delegatedAgentName ?? "Agent"} asks`;
  if (status === "review") return mine ? "My agent · review" : "Needs review";
  if (active) {
    if (issue.squadLeaderId && issue.squadLeaderId === issue.delegatedAgentId) return "Leader routing";
    if (mine) return status === "queued" ? "My agent · queued" : "My agent · running";
    return status === "queued" ? "Queued" : "Running";
  }
  if (status === "failed") return "Run failed";
  if (status === "changes_requested") return "Changes asked";
  return null;
}
