import { getDb } from "@/db/client";
import { TacosError } from "@/lib/tacos-error";

/**
 * Plan item 12 (decision 19, design-final p04/02): on the agent's page the person stops any of
 * its runs, or adds an instruction to the one running. Who may: the person the run works for
 * (a personal agent's member, or whoever started a shared agent's run) and a shared agent's manager.
 */
type RunRow = { id: string; user_id: string; status: string; source: string; issue_id: string | null; personal: number | null; created_by: string | null; manager_id: string | null };

const sqlite = () => getDb().$client;

function runFor(workspaceId: string, userId: string, runId: string): RunRow {
  const row = sqlite().prepare(`SELECT r.id, r.user_id, r.status, r.source, r.issue_id, a.personal, a.created_by, a.manager_id
    FROM agent_runs r LEFT JOIN workspace_agents a ON a.id = r.agent_id WHERE r.id = ? AND r.workspace_id = ?`).get(runId, workspaceId) as RunRow | undefined;
  if (!row) throw new TacosError("Run not found", 404);
  const mine = row.personal ? row.created_by === userId : row.user_id === userId || row.manager_id === userId;
  if (!mine) throw new TacosError("Only the person this run works for can stop it or add an instruction", 403);
  return row;
}

/** Stops a queued or running run; it ends as cancelled. Stopping a finished run changes nothing. */
export async function stopRun(workspaceId: string, userId: string, runId: string): Promise<"cancelled" | string> {
  const row = runFor(workspaceId, userId, runId);
  if (row.status !== "queued" && row.status !== "running") return row.status;
  const { cancelLiveRun } = await import("@/lib/runner/hub");
  const { abortApiRun } = await import("@/lib/agent-delegation");
  // A live run ends through its own event stream, which records "cancelled"; anything else is marked here.
  const live = row.source === "runner" ? cancelLiveRun(row.id) : abortApiRun(row.id);
  if (!live) {
    sqlite().prepare("UPDATE agent_runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued','running')").run(new Date().toISOString(), row.id);
  }
  if (row.issue_id) sqlite().prepare("UPDATE issues SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), row.issue_id);
  return "cancelled";
}

/**
 * Adds an instruction to the running turn ("Added to the current turn"). Refused, with a
 * message to say so, until the harness confirmed the turn started, and on harnesses that
 * cannot take one mid-turn.
 */
export async function addInstruction(workspaceId: string, userId: string, runId: string, text: string): Promise<void> {
  const row = runFor(workspaceId, userId, runId);
  const instruction = text.trim();
  if (!instruction) throw new TacosError("Write the instruction first", 400);
  if (instruction.length > 4000) throw new TacosError("An instruction is at most 4000 characters", 400);
  if (row.status === "queued") throw new TacosError("It can’t take an instruction yet. Try again once the run has started.", 409);
  if (row.status !== "running" || row.source !== "runner") throw new TacosError("This run is not running", 409);
  const { addRunInstruction } = await import("@/lib/runner/hub");
  addRunInstruction(row.id, instruction);
}
