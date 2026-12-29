import { and, desc, eq, gte } from "drizzle-orm";
import { getDb } from "@/db/client";
import { mcpAgentPresence } from "@/db/schema";

const ACTIVE_WINDOW_MS = 15 * 60_000;

export type ActiveMcpAgent = {
  actorKey: string;
  agentName: string;
  projectId: string | null;
  focusIssueId: string | null;
  lastSeenAt: string;
};

export function sanitizeAgentName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim().slice(0, 40);
  return cleaned || null;
}

export function recordMcpPresence(input: {
  workspaceId: string;
  actorKey: string;
  projectId?: string | null;
  agentName: string;
  focusIssueId?: string | null;
}): void {
  const name = sanitizeAgentName(input.agentName) ?? "MCP Agent";
  const now = new Date().toISOString();
  try {
    getDb()
      .insert(mcpAgentPresence)
      .values({
        workspaceId: input.workspaceId,
        actorKey: input.actorKey,
        projectId: input.projectId ?? null,
        agentName: name,
        focusIssueId: input.focusIssueId ?? null,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: [mcpAgentPresence.workspaceId, mcpAgentPresence.actorKey],
        set: {
          projectId: input.projectId ?? null,
          agentName: name,
          ...(input.focusIssueId !== undefined ? { focusIssueId: input.focusIssueId } : {}),
          lastSeenAt: now,
        },
      })
      .run();
  } catch {
    // Presence tracking is best-effort and must never fail an MCP call.
  }
}

export function listActiveMcpAgents(workspaceId: string, projectId?: string | null): ActiveMcpAgent[] {
  const since = new Date(Date.now() - ACTIVE_WINDOW_MS).toISOString();
  try {
    const where = projectId
      ? and(
          eq(mcpAgentPresence.workspaceId, workspaceId),
          eq(mcpAgentPresence.projectId, projectId),
          gte(mcpAgentPresence.lastSeenAt, since)
        )
      : and(eq(mcpAgentPresence.workspaceId, workspaceId), gte(mcpAgentPresence.lastSeenAt, since));
    return getDb()
      .select({
        actorKey: mcpAgentPresence.actorKey,
        agentName: mcpAgentPresence.agentName,
        projectId: mcpAgentPresence.projectId,
        focusIssueId: mcpAgentPresence.focusIssueId,
        lastSeenAt: mcpAgentPresence.lastSeenAt,
      })
      .from(mcpAgentPresence)
      .where(where)
      .orderBy(desc(mcpAgentPresence.lastSeenAt))
      .all();
  } catch {
    return [];
  }
}
