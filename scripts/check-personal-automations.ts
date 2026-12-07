// Plan item 13 (design-final p16/05): personal automations. A member (not only an admin) adds
// their own; nobody else lists, switches or removes it; the 9:00 template is listed off and only
// runs once switched on; the workspace's Automations list and its triggers never see these; at
// its time one read-only run of the person's agent is queued, once that day, outside proactive
// mode's hourly limit; in that run changing a task (anyone's) is refused.
// Run: npx tsx scripts/check-personal-automations.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-personal-automations-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function statusOf(fn: () => unknown): Promise<number> {
  try { await fn(); return 200; } catch (error) { return (error as { status?: number }).status ?? -1; }
}

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const auto = await import("../src/lib/org/personal-automations");
  const { getAutomationSettingsView, listEnabledAutomationRules, listDueAutomationRules } = await import("../src/lib/automations/store");
  const { decideToolApproval } = await import("../src/lib/agent-tool-policy");
  const { AGENT_TOOLS } = await import("../src/lib/agent-tools");
  const { wakeProactive, setProactiveSettings } = await import("../src/lib/org/proactive");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "sam", now);
  // You are a plain member; Sam is an admin.
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", "owner", "member", now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", "sam", "admin", now);
  await agents.ensurePersonalAgent("ws", "owner");

  // 1. The template is listed, off; nothing is stored yet.
  const first = auto.listPersonalAutomations("ws", "owner");
  assert.equal(first.length, 1);
  assert.equal(first[0].template, "sort-inbox");
  assert.equal(first[0].enabled, false, "the template is off by default");
  assert.equal(db.prepare("SELECT count(*) FROM automation_rules").pluck().get(), 0);

  // 2. A member adds their own; Sam (an admin) cannot see, switch or remove it.
  const weekly = auto.addPersonalAutomation("ws", "owner", { name: "draft my weekly update", detail: "From tasks I closed this week", at: "16:00", days: [5] });
  assert.equal(weekly.enabled, true);
  assert.equal(auto.listPersonalAutomations("ws", "sam").some((one) => one.id === weekly.id), false, "Sam's list has only Sam's");
  assert.equal(await statusOf(() => auto.setPersonalAutomationEnabled("ws", "sam", weekly.id, false)), 403);
  assert.equal(await statusOf(() => auto.removePersonalAutomation("ws", "sam", weekly.id)), 403);
  assert.equal(await statusOf(() => auto.listPersonalAutomations("ws", "nobody")), 403, "a non-member is refused");
  assert.equal(await statusOf(() => auto.addPersonalAutomation("ws", "owner", { name: "x", at: "25:00", days: [1] })), 400);
  assert.equal(await statusOf(() => auto.addPersonalAutomation("ws", "owner", { name: "x", at: "09:00", days: [] })), 400);

  // 3. The workspace's Automations never see personal ones.
  const view = await getAutomationSettingsView("ws", "sam");
  assert.equal(view.rules.length, 0, "not on the workspace Automations page");
  assert.equal((await listDueAutomationRules()).length, 0);
  assert.equal((await listEnabledAutomationRules("ws", "task.created")).length, 0);

  // 4. Its time: Friday 16:00 local. Before it nothing; at it one run; again nothing.
  const friday = (h: number, m = 0) => { const d = new Date(2026, 11, 11, h, m); assert.equal(d.getDay(), 5); return d; };
  db.prepare("UPDATE automation_rules SET last_run_at = ? WHERE id = ?").run(new Date(2026, 11, 10).toISOString(), weekly.id);
  assert.deepEqual(await auto.runDuePersonalAutomations(friday(15, 59)), [], "not before its time");
  const runs = await auto.runDuePersonalAutomations(friday(16, 1));
  assert.equal(runs.length, 1, "one run at its time");
  assert.deepEqual(await auto.runDuePersonalAutomations(friday(16, 2)), [], "once that day");
  assert.deepEqual(await auto.runDuePersonalAutomations(new Date(2026, 11, 12, 16, 1)), [], "not on Saturday");
  const run = db.prepare("SELECT r.payload, r.proactive, t.title FROM agent_runs r JOIN agent_threads t ON t.id = r.thread_id WHERE r.id = ?").get(runs[0]) as { payload: string; proactive: string; title: string };
  const payload = JSON.parse(run.payload) as { proactive?: number; automation?: string };
  assert.equal(payload.proactive, 1, "the run is read-only");
  assert.equal(payload.automation, weekly.id);
  assert.equal(run.proactive, "automation", "marked as an automation, outside the payload");
  assert.equal(run.title, "Friday 16:00, draft my weekly update");

  // 5. In that run (read-only) changing a task is refused, whoever's it is; notes and suggestions run.
  const grant = { approval: "full" as const, autoApproveTurn: false, autoApproveTools: [], neverAutoApproveTools: [], readOnly: true };
  const tool = (name: string) => AGENT_TOOLS.find((one) => one.name === name)!;
  for (const name of ["update_tasks", "create_tasks", "add_comment", "delete_task", "edit_doc"]) {
    assert.equal(decideToolApproval(tool(name), grant), "deny", `${name} is refused`);
  }
  assert.equal(decideToolApproval(tool("suggest"), grant), "run");
  assert.equal(decideToolApproval(tool("remember"), grant), "run");

  // 6. It does not use proactive mode's hourly run, which still wakes.
  await setProactiveSettings("ws", "owner", { on: true, perHour: 1 });
  assert.ok(await wakeProactive({ workspaceId: "ws", userId: "owner", reason: "inbox" }), "proactive still wakes");

  // 7. Switching the template on stores it; switched on after 9:00 it first runs the next day.
  const list = auto.setPersonalAutomationEnabled("ws", "owner", "template:sort-inbox", true);
  const template = list.find((one) => one.template === "sort-inbox")!;
  assert.equal(template.enabled, true);
  assert.ok(!template.id.startsWith("template:"), "written as the person's rule");
  const later = new Date(Date.now() + 60_000);
  const sameDay = later.getHours() >= 9 ? await auto.runDuePersonalAutomations(later) : [];
  assert.equal(sameDay.filter((id) => (JSON.parse(db.prepare("SELECT payload FROM agent_runs WHERE id = ?").pluck().get(id) as string) as { automation: string }).automation === template.id).length, 0,
    "switched on after its time, it waits for the next day");
  assert.equal(await statusOf(() => auto.removePersonalAutomation("ws", "owner", template.id)), 400, "the template is switched off, not removed");
  auto.removePersonalAutomation("ws", "owner", weekly.id);
  assert.equal(auto.listPersonalAutomations("ws", "owner").length, 1);

  closeDb?.();
  console.log("personal automations: ok");
}

main().catch((error) => { console.error(error); process.exit(1); });
