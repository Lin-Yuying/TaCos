// Workspace harness switches govern shared agents (and workspace automations, which delegate to
// them). A member's own Agent (My agent, their chats, their personal automations) ignores them.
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

  // 1. The personal gate ignores the switches; the workspace check reads them.
  const allOff = Object.fromEntries(harness.FIRST_CLASS_HARNESS_IDS.map((id) => [id, false]));
  const detects = harness.FIRST_CLASS_HARNESS_IDS.map((id) => ({ id, label: id, installed: true, binary: `/bin/${id}`, version: "1", ready: true, error: null, hint: null }));
  assert(harness.harnessGate(allOff, [], detects).agentAllowed === false, "the workspace gate still closes when all are off");
  const personal = harness.getPersonalHarnessGate([], detects).enabledReady.map((row) => row.id);
  // Pi and Claude Code need the viewer's API, which this viewer has not added.
  assert(personal.join() === detects.map((row) => row.id).filter((id) => id !== "pi" && id !== "claude").join(), `the personal gate lists every ready harness (${personal})`);
  assert(!(await harness.harnessOffInWorkspace(ws, "opencode")), "a harness is on until an admin turns it off");
  await harness.setHarnessEnabled(ws, "opencode", false);
  assert(await harness.harnessOffInWorkspace(ws, "opencode"), "the switch is read back");
  const view = await harness.getHarnessSettingsView(ws, [], detects);
  assert(view.gate.agentAllowed && view.gate.enabledReady.some((row) => row.id === "opencode"), "Settings shows the viewer's own Agent unaffected");
  assert(view.rules.find((rule) => rule.id === "opencode")?.enabled === false, "Settings shows the switch off");
  const partial = await harness.getHarnessSettingsView(ws, [], [detects[0], { ...detects[0], id: "dsh" as never }]);
  assert(partial.rules.length === harness.FIRST_CLASS_HARNESS_IDS.length, "Workspace rules list every built-in harness, whatever this computer has");
  assert(partial.rows.map((row) => row.id).join() === harness.FIRST_CLASS_HARNESS_IDS.join(), "This computer lists the built-in harnesses only, unknown ones dropped");
  assert(partial.rows.slice(1).every((row) => !row.installed), "a harness the computer did not report shows as not installed");

  // 2. A shared agent on that harness is unavailable with the admin hint; the personal one is not.
  const agents = await listAgents(ws, userId);
  const shared = agents.find((agent) => agent.id === sharedId);
  const mine = agents.find((agent) => agent.id === mineId);
  assert(shared && !shared.available && shared.availabilityHint === harness.HARNESS_OFF_HINT, `a shared agent obeys the switch (${JSON.stringify(shared?.availabilityHint)})`);
  assert(mine && mine.availabilityHint !== harness.HARNESS_OFF_HINT, "a member's own agent ignores the switch");
  let refused = "";
  try {
    await resolveDelegationAgent({ workspaceId: ws, userId, agentId: sharedId });
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error);
  }
  assert(refused === harness.HARNESS_OFF_HINT, `delegating to the shared agent is refused (${refused})`);

  // 3. Back on: the hint goes away.
  await harness.setHarnessEnabled(ws, "opencode", true);
  const again = (await listAgents(ws, userId)).find((agent) => agent.id === sharedId);
  assert(again?.availabilityHint !== harness.HARNESS_OFF_HINT, "turning it back on lifts the rule");

  console.log("check-harness-scope: pass (switches gate shared agents and delegation; My agent and Settings' own Agent ignore them)");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
