import { getDb } from "@/db/client";
import { agentRuns } from "@/db/schema";
import { eq } from "drizzle-orm";
import { waitForAgentApproval } from "@/lib/agent-sessions";
import { ownsRun, runTurnApproved, runnerUserFor } from "@/lib/runner/hub";

const PENDING_AFTER_MS = 240_000;

// A harness's own permission request (Codex). The card already reached the browser as an event;
// this waits for the person's answer.
export async function POST(request: Request) {
  const userId = await runnerUserFor(request);
  if (!userId) return Response.json({ error: "Runner token is not valid" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { runId?: unknown; requestId?: unknown } | null;
  const runId = typeof body?.runId === "string" ? body.runId : "";
  const requestId = typeof body?.requestId === "string" ? body.requestId : "";
  if (!runId || !requestId) {
    return Response.json({ error: "runId and requestId are required" }, { status: 400 });
  }
  if (!(await ownsRun(userId, runId))) return Response.json({ error: "Not your run" }, { status: 403 });
  const [run] = await getDb()
    .select({ workspaceId: agentRuns.workspaceId, threadId: agentRuns.threadId, userId: agentRuns.userId })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId))
    .limit(1);
  // A fetch gives up on a silent server after five minutes, and a person may take longer.
  const expired = AbortSignal.timeout(PENDING_AFTER_MS);
  const decision = await waitForAgentApproval(requestId, {
    signal: AbortSignal.any([request.signal, expired]),
    owner: run
      ? { workspaceId: run.workspaceId, threadId: run.threadId ?? undefined, runId, userId: run.userId }
      : { runId, userId },
  });
  if (expired.aborted) return Response.json({ pending: true });
  return Response.json({ decision, turnApproved: runTurnApproved(runId) });
}
