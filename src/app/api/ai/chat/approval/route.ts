import { requireWorkspace } from "@/lib/auth";
import { getAgentThread } from "@/lib/agent-threads";
import {
  answerAgentApproval,
  hasApprovalWaiter,
  markTurnAutoApprove,
  type ApprovalDecision,
} from "@/lib/agent-sessions";
import { TacosError } from "@/lib/issues";

// The Browser's Allow / Deny card posts here. The pending write has already been paused
// in this process; answering it releases the harness to run the tool call (or not). Choosing
// "Allow for this turn" also stops the cards for the rest of that turn.
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      workspaceId?: unknown;
      threadId?: unknown;
      requestId?: unknown;
      decision?: unknown;
    };
    const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
    const rawDecision = typeof body.decision === "string" ? body.decision : "";
    if (!workspaceId || !threadId || !requestId) {
      throw new TacosError("workspaceId, threadId and requestId are required", 400);
    }
    if (rawDecision !== "accept" && rawDecision !== "accept-turn" && rawDecision !== "decline") {
      throw new TacosError("Invalid decision", 400);
    }
    const wholeTurn = rawDecision === "accept-turn";
    const decision: ApprovalDecision = rawDecision === "accept" || wholeTurn ? "accept" : "decline";
    const access = await requireWorkspace(workspaceId);
    // Only someone who can read this conversation may answer its permission cards.
    await getAgentThread(workspaceId, access.user.id, threadId);
    const owner = { workspaceId, threadId, userId: access.user.id };
    // Verify waiter ownership BEFORE marking the turn auto-approved.
    if (!hasApprovalWaiter(requestId, owner)) {
      throw new TacosError("That request is no longer waiting for an answer", 404);
    }
    const marked = wholeTurn && markTurnAutoApprove(threadId, access.user.id);
    if (!answerAgentApproval(requestId, decision, owner)) {
      throw new TacosError("That request is no longer waiting for an answer", 404);
    }
    return Response.json({ ok: true, decision, turnApproved: Boolean(marked) });
  } catch (err) {
    const status = err instanceof TacosError ? err.status : 500;
    const message = err instanceof TacosError ? err.message : "Could not answer the request";
    return Response.json({ error: message }, { status });
  }
}
