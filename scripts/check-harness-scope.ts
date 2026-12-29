// There are no workspace harness switches: a shared agent runs on whatever its manager's computer
// has ready, and a switch saved by an older version no longer blocks it.
// Run: npx tsx scripts/check-harness-scope.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-harness-scope-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { workspaceMembers } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const harness = await import("../src/lib/harness");
  const { listAgents, resolveDelegationAgent } = await import("../src/lib/workspace-agents");
  const db = getDb();

  const [member] = await db.select().from(workspaceMembers).where(eq(workspaceMembers.role, "admin")).limit(1);
  const ws = member.workspaceId;
  const userId = member.userId;
  const now = new Date().toISOString();
  const insert = db.$client.prepare(`INSERT INTO workspace_agents(id, workspace_id, name, source, engine, personal, user_id, created_by, manager_id, created_at, updated_at)
    VALUES(?, ?, ?, 'harness', 'opencode', ?, ?, ?, ?, ?, ?)`);
  const sharedId = crypto.randomUUID();
  const mineId = crypto.randomUUID();
  insert.run(sharedId, ws, "Scope Shared", 0, null, userId, userId, now, now);
  insert.run(mineId, ws, "Scope Mine", 1, userId, userId, userId, now, now);

  // 1. The personal gate lists every ready harness; Settings lists the built-in harnesses only.
  const allOff = Object.fromEntries(harness.FIRST_CLASS_HARNESS_IDS.map((id) => [id, false]));
  const detects = harness.FIRST_CLASS_HARNESS_IDS.map((id) => ({ id, label: id, installed: true, binary: `/bin/${id}`, version: "1", ready: true, error: null, hint: null }));
  assert(harness.harnessGate(allOff, [], detects).agentAllowed === false, "the gate still closes when every harness is off");
  const personal = harness.getPersonalHarnessGate([], detects).enabledReady.map((row) => row.id);
  // Pi and Claude Code need the viewer's API, which this viewer has not added.
  assert(personal.join() === detects.map((row) => row.id).filter((id) => id !== "pi" && id !== "claude").join(), `the personal gate lists every ready harness (${personal})`);
  const partial = await harness.getHarnessSettingsView(ws, [], [detects[0], { ...detects[0], id: "unknown-engine" as never }]);
  assert(!("rules" in partial), "Settings has no workspace rules");
  assert(partial.rows.map((row) => row.id).join() === harness.FIRST_CLASS_HARNESS_IDS.join(), "This computer lists the built-in harnesses only, unknown ones dropped");
  assert(partial.rows.slice(1).every((row) => !row.installed), "a harness the computer did not report shows as not installed");

  // 2. A switch an older version saved ("opencode off") no longer blocks the shared agent.
  db.$client.prepare("INSERT INTO ai_settings(workspace_id, base_url, model, api_key, enabled, updated_at, engine, proxy, harness_enabled) VALUES(?, '', '', '', 1, ?, 'api', '', ?) ON CONFLICT(workspace_id) DO UPDATE SET harness_enabled = excluded.harness_enabled")
    .run(ws, now, JSON.stringify({ opencode: false }));
  const agents = await listAgents(ws, userId);
  const shared = agents.find((agent) => agent.id === sharedId);
  const mine = agents.find((agent) => agent.id === mineId);
  assert(shared && !/turned this harness off/.test(shared.availabilityHint ?? ""), `a shared agent ignores the old switch (${JSON.stringify(shared?.availabilityHint)})`);
  assert(mine && !/turned this harness off/.test(mine.availabilityHint ?? ""), "a member's own agent ignores it too");
  let refused = "";
  try {
    await resolveDelegationAgent({ workspaceId: ws, userId, agentId: sharedId });
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error);
  }
  assert(!/turned this harness off/.test(refused), `delegating is not refused by the old switch (${refused})`);

  console.log("check-harness-scope: pass (no workspace switches; an old saved switch blocks nothing)");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
