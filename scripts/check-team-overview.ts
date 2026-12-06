// Team › All (design-final-20261204 p14/01): people with role, presence and last seen; shared
// agents with manager, where they run and their latest run; personal agents are not listed.
// Run: npx tsx scripts/check-team-overview.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-team-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const { teamOverview } = await import("../src/lib/org/team");
  const db = getDb().$client;
  const now = new Date("2026-12-05T12:00:00.000Z");
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"], ["alex", "Alex Chen"], ["rain", "Rain Lam"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at,email) VALUES(?,?,?,?,?,?)").run(id, id, name, "fixture", now.toISOString(), `${id}@example.com`);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now.toISOString());
  for (const [user, role] of [["owner", "admin"], ["sam", "admin"], ["alex", "member"], ["rain", "member"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now.toISOString());
  }
  const seen = db.prepare("INSERT INTO member_presence(workspace_id,user_id,seen_at) VALUES(?,?,?)");
  seen.run("ws", "owner", at(0.5));
  seen.run("ws", "rain", at(125));
  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", description: "Codex on Alex’s Mac", source: "harness", engine: "codex" });
  const scout = await agents.createAgent({ workspaceId: "ws", userId: "sam", name: "Scout", source: "api" });
  const triage = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Triage", source: "harness", engine: "codex" });
  await agents.ensurePersonalAgent("ws", "owner");
  db.prepare("INSERT INTO runner_status(user_id,capabilities,last_seen_at) VALUES(?,?,?)").run("alex", "{}", at(0.2));
  db.prepare("INSERT INTO runner_status(user_id,capabilities,last_seen_at) VALUES(?,?,?)").run("owner", "{}", at(10));
  db.prepare("INSERT INTO agent_runs(id,user_id,workspace_id,payload,status,agent_id,created_at) VALUES(?,?,?,?,?,?,?)").run("r1", "alex", "ws", "{}", "done", builder.id, at(90));
  db.prepare("INSERT INTO agent_runs(id,user_id,workspace_id,payload,status,agent_id,created_at) VALUES(?,?,?,?,?,?,?)").run("r2", "alex", "ws", "{}", "done", builder.id, at(30));

  const team = teamOverview("ws", now);
  assert.deepEqual(team.people.map((p) => [p.displayName, p.role, p.online]), [
    ["You", "owner", true], ["Sam Rivera", "co-admin", false], ["Alex Chen", "member", false], ["Rain Lam", "member", false],
  ], "join order, roles, online within 90 s");
  assert.equal(team.people[0].email, "owner@example.com");
  assert.equal(team.people[3].lastSeenAt, at(125), "last seen kept for Away");
  assert.equal(team.people[1].lastSeenAt, null, "never seen");
  assert.deepEqual(team.agents.map((a) => a.name), ["Builder", "Scout", "Triage"], "shared agents only, oldest first");
  const byName = Object.fromEntries(team.agents.map((a) => [a.name, a]));
  assert.equal(byName.Builder.place, "runner-online", "its manager's runner polled just now");
  assert.equal(byName.Scout.place, "server", "an API agent runs on the server");
  assert.equal(byName.Triage.place, "runner-offline", "its manager's runner went quiet");
  assert.equal(byName.Builder.managerName, "Alex Chen");
  assert.equal(byName.Builder.lastRunAt, at(30), "the latest run");
  assert.equal(byName.Scout.lastRunAt, null);
  assert.equal(byName.Builder.description, "Codex on Alex’s Mac");

  // The manager leaves: the agent shows paused, with no manager.
  db.prepare("UPDATE workspace_agents SET manager_id = NULL WHERE id = ?").run(triage.id);
  assert.equal(teamOverview("ws", now).agents.find((a) => a.id === triage.id)?.place, "paused");
  // On one computer (no server) a harness agent runs here.
  process.env.TACOS_SERVER_MODE = "";
  assert.equal(teamOverview("ws", now).agents.find((a) => a.id === builder.id)?.place, "this-computer");
  assert.ok(scout.id);

  console.log("check-team-overview: pass (roles, presence, last seen, shared agents only, run place, latest run, paused)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
