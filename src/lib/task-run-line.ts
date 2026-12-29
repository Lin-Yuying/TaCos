import type { Issue } from "@/lib/issues";

/**
 * The task list's run column (design-final p02/01, p05/01): what the task's latest agent run is
 * doing, in a few words. Supports:
 * - viewer's own personal agent (running / idle / asks / review)
 * - teammate's personal agent (read-only status visibility on project cards, private memory/chat)
 * - shared agents & Squad routing
 * - external MCP agent active claims
 */
export function taskRunLine(
  issue: Pick<
    Issue,
    | "delegatedAgentId"
    | "delegatedAgentName"
    | "delegatedAgentPersonal"
    | "delegatedAgentOwnerName"
    | "delegatedBy"
    | "delegationStatus"
    | "delegationIdle"
    | "squadLeaderId"
    | "claimedBy"
    | "claimedAgentName"
  >,
  asks = false,
  viewerId?: string | null,
): string | null {
  const status = issue.delegationStatus;
  if (issue.delegatedAgentId && status) {
    const isPersonal = issue.delegatedAgentPersonal;
    const isViewerPersonal = isPersonal && (!viewerId || issue.delegatedBy === viewerId);
    const ownerShort = (issue.delegatedAgentOwnerName ?? "").trim().split(/\s+/)[0];
    const personalLabel = isViewerPersonal
      ? "My agent"
      : ownerShort
        ? `${ownerShort}’s agent`
        : "Teammate’s agent";
    const active = status === "running" || status === "queued";
    if (asks && active) return isViewerPersonal ? "My agent · asks" : `${isPersonal ? personalLabel : (issue.delegatedAgentName ?? "Agent")} · asks`;
    if (status === "review") return isViewerPersonal ? "My agent · review" : "Needs review";
    if (active) {
      if (issue.squadLeaderId && issue.squadLeaderId === issue.delegatedAgentId) return "Leader routing";
      if (status === "running" && issue.delegationIdle) {
        return isPersonal ? `${personalLabel} · idle` : `${issue.delegatedAgentName ?? "Agent"} · idle`;
      }
      if (isPersonal) return status === "queued" ? `${personalLabel} · queued` : `${personalLabel} · running`;
      return status === "queued" ? "Queued" : "Running";
    }
    if (status === "failed") return "Run failed";
    if (status === "changes_requested") return "Changes asked";
  }
  if (issue.claimedBy && issue.claimedAgentName) {
    return `${issue.claimedAgentName} · MCP`;
  }
  return null;
}
