import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users, workspaceAgents } from "@/db/schema";

// Agent org decision 13: a personal agent takes work only from its owner. When someone
// @-mentions it, no run starts; the mention goes to the owner instead.

export type MentionedPersonalAgent = { agentName: string; ownerId: string };

/** Personal agents among the mentioned usernames (lower-cased), with their owner. */
export async function mentionedPersonalAgents(
  workspaceId: string,
  usernames: string[]
): Promise<MentionedPersonalAgent[]> {
  if (usernames.length === 0) return [];
  return getDb()
    .select({ agentName: workspaceAgents.name, ownerId: workspaceAgents.createdBy })
    .from(workspaceAgents)
    .innerJoin(users, eq(users.id, workspaceAgents.userId))
    .where(
      and(
        eq(workspaceAgents.workspaceId, workspaceId),
        eq(workspaceAgents.personal, 1),
        eq(users.kind, "agent"),
        inArray(sql`lower(${users.username})`, usernames)
      )
    );
}

// Decision 14: a personal agent's writes show as "<owner>'s agent" in timelines. The stored
// label carries the owner's id; readers turn it into the owner's current display name.
const PERSONAL_LABEL = "personal:";

export function personalAgentLabel(ownerId: string): string {
  return `${PERSONAL_LABEL}${ownerId}`;
}

export function personalAgentOwnerId(label: string | null | undefined): string | null {
  return label?.startsWith(PERSONAL_LABEL) ? label.slice(PERSONAL_LABEL.length) || null : null;
}

/** Owner display names for the personal-agent labels among `labels`, keyed by label. */
export async function personalAgentOwnerNames(labels: (string | null | undefined)[]): Promise<Map<string, string>> {
  const ids = [...new Set(labels.map(personalAgentOwnerId).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({ id: users.id, displayName: users.displayName })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(rows.map((row) => [personalAgentLabel(row.id), row.displayName]));
}

/** Whether this agent is someone's personal agent; returns the owner id. */
export async function personalAgentOwner(agentId: string | null | undefined): Promise<string | null> {
  if (!agentId) return null;
  const [row] = await getDb()
    .select({ personal: workspaceAgents.personal, ownerId: workspaceAgents.createdBy })
    .from(workspaceAgents)
    .where(eq(workspaceAgents.id, agentId))
    .limit(1);
  return row?.personal ? row.ownerId : null;
}
