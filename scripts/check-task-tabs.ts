// Tasks page (design-final-20261204 p02, p05/01–02): the five tabs list the right tasks, Assigned
// and Subscribed always mean the signed-in member, and the run column names what the latest run
// is doing (Leader routing, Needs review, My agent · asks …).
// Run: npx tsx scripts/check-task-tabs.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-task-tabs-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const { issues, users, workspaceMembers } = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const { createAgent, ensurePersonalAgent } = await import("../src/lib/workspace-agents");
  const { queryTaskView } = await import("../src/lib/task-query");
  const { taskRunLine } = await import("../src/lib/task-run-line");

  const db = getDb();
  const sqlite = db.$client;
  const [alex] = await db.select().from(users).where(eq(users.username, "alex"));
  const [sam] = await db.select().from(users).where(eq(users.username, "sam"));
  const [membership] = await db.select().from(workspaceMembers).where(and(eq(workspaceMembers.userId, alex.id), eq(workspaceMembers.role, "admin")));
  const ws = membership.workspaceId;
  const tasks = await db.select().from(issues).where(eq(issues.workspaceId, ws)).limit(6);
  const now = new Date().toISOString();
  const ids = async (query: Parameters<typeof queryTaskView>[2], user = alex.id) => (await queryTaskView(ws, user, query)).items.map((item) => item.id);

  // Alex's My agent and a shared agent.
  const personal = await ensurePersonalAgent(ws, alex.id);
  const mine = { id: personal.id, userId: (sqlite.prepare("SELECT user_id AS u FROM workspace_agents WHERE id = ?").get(personal.id) as { u: string | null }).u };
  assert(mine.userId, "My agent has a member row to assign tasks to");
  const shared = await createAgent({ workspaceId: ws, userId: alex.id, name: "Builder", source: "api" });
  const setTask = (index: number, status: string, assignee: string | null) => {
    sqlite.prepare("UPDATE issues SET status = ?, claimed_by = NULL, review_status = 'approved' WHERE id = ?").run(status, tasks[index].id);
    sqlite.prepare("DELETE FROM issue_assignees WHERE issue_id = ?").run(tasks[index].id);
    if (assignee) sqlite.prepare("INSERT INTO issue_assignees (issue_id, user_id, created_at) VALUES (?, ?, ?)").run(tasks[index].id, assignee, now);
  };
  for (let index = 0; index < tasks.length; index++) setTask(index, "done", sam.id);
  setTask(0, "todo", alex.id);
  setTask(1, "in_progress", mine.userId);
  setTask(2, "done", alex.id);
  setTask(3, "todo", null);
  setTask(4, "todo", sam.id);

  // 1. Assigned: open tasks for Alex or Alex's My agent, not finished ones.
  const assigned = await ids({ assignedTo: alex.id, status: "active" });
  assert(assigned.includes(tasks[0].id) && assigned.includes(tasks[1].id), "Assigned lists Alex's task and his My agent's task");
  assert(!assigned.includes(tasks[2].id) && !assigned.includes(tasks[4].id), "Assigned leaves out done tasks and Sam's");
  // The client cannot ask for someone else's Assigned or Subscribed list.
  const forged = await ids({ assignedTo: sam.id, status: "active" });
  assert(forged.join() === assigned.join(), "assignedTo is the signed-in member whatever the client sends");

  // 2. Unassigned: open and nobody's.
  const open = await ids({ assigneeId: null, status: "open" });
  assert(open.includes(tasks[3].id) && !open.includes(tasks[0].id), "Unassigned lists only open tasks with no assignee");

  // 3. Subscribed: followed and not muted.
  sqlite.prepare("DELETE FROM watchers WHERE user_id = ?").run(alex.id);
  sqlite.prepare("INSERT INTO watchers (workspace_id, user_id, scope_type, scope_id, source, muted, created_at) VALUES (?, ?, 'issue', ?, 'manual', 0, ?)").run(ws, alex.id, tasks[4].id, now);
  sqlite.prepare("INSERT INTO watchers (workspace_id, user_id, scope_type, scope_id, source, muted, created_at) VALUES (?, ?, 'issue', ?, 'manual', 1, ?)").run(ws, alex.id, tasks[3].id, now);
  const subscribed = await ids({ watcherId: alex.id });
  assert(subscribed.length === 1 && subscribed[0] === tasks[4].id, "Subscribed lists followed tasks and leaves out muted ones");

  // 4. Created.
  sqlite.prepare("UPDATE issues SET created_by = ? WHERE id = ?").run(sam.id, tasks[5].id);
  assert((await ids({ createdByUserId: sam.id })).includes(tasks[5].id), "Created lists the tasks someone opened");

  // 5. The run column.
  const runs = (await queryTaskView(ws, alex.id, {})).items;
  const run = (id: string, status: string, agent: string, review: string | null = null) =>
    sqlite.prepare("INSERT INTO agent_runs (id, user_id, workspace_id, issue_id, payload, status, agent_id, source, review_status, model, created_at) VALUES (?, ?, ?, ?, '{}', ?, ?, 'api', ?, '', ?)")
      .run(id, alex.id, ws, tasks[0].id, status, agent, review, new Date(Date.now() + runs.length).toISOString());
  run("r1", "running", mine.id);
  let row = (await queryTaskView(ws, alex.id, {})).items.find((item) => item.id === tasks[0].id)!;
  assert(taskRunLine(row) === "My agent · running" && taskRunLine(row, true) === "My agent · asks", `My agent: ${taskRunLine(row)}`);
  sqlite.prepare("UPDATE agent_runs SET status = 'done', review_status = 'pending', created_at = ? WHERE id = 'r1'").run("2000-01-01T00:00:00.000Z");
  run("r2", "done", shared.id, "pending");
  row = (await queryTaskView(ws, alex.id, {})).items.find((item) => item.id === tasks[0].id)!;
  assert(taskRunLine(row) === "Needs review", `shared agent waiting: ${taskRunLine(row)}`);
  sqlite.prepare("INSERT INTO squads (id, workspace_id, name, description, leader_agent_id, instructions, created_by, created_at, updated_at) VALUES ('sq', ?, 'Core Squad', '', ?, '', ?, ?, ?)").run(ws, shared.id, alex.id, now, now);
  sqlite.prepare("UPDATE issues SET squad_id = 'sq' WHERE id = ?").run(tasks[0].id);
  sqlite.prepare("UPDATE agent_runs SET status = 'running', review_status = NULL WHERE id = 'r2'").run();
  row = (await queryTaskView(ws, alex.id, {})).items.find((item) => item.id === tasks[0].id)!;
  assert(row.squadName === "Core Squad" && taskRunLine(row) === "Leader routing", `squad leader: ${taskRunLine(row)}`);

  closeDb();
  console.log("check-task-tabs: pass");
}

main().catch((error) => {
  console.error("check-task-tabs: fail -", error instanceof Error ? error.message : error);
  process.exit(1);
});
