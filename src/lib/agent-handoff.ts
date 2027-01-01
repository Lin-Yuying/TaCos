import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentRuns } from "@/db/schema";

const OPEN = ["queued", "running"];

/** A person's chat turn must not cross an active delegated task run on the same conversation. */
export async function openHandoffOnThread(threadId: string): Promise<boolean> {
  const rows = await getDb()
    .select({ issueId: agentRuns.issueId })
    .from(agentRuns)
    .where(and(eq(agentRuns.threadId, threadId), inArray(agentRuns.status, OPEN)));
  return rows.some((row) => row.issueId);
}
