// Assignee and @ candidates (design-final-20261204 p06/02, p02/02; plan item 16): shared agents
// join people in pickers with "Managed by …"; a personal agent is offered as an assignee only to
// its own member; in @, a teammate's personal agent only notifies them. Each entry has a kind.
// Run: npx tsx scripts/check-assignee-candidates.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-candidates-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const { assigneeCandidates, mentionCandidates } = await import("../src/lib/org/assignees");
  const { listMembers, removeMember } = await import("../src/lib/issues");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name, at] of [["you", "Avery", "1"], ["sam", "Sam Rivera", "2"], ["alex", "Alex Chen", "3"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", id, id === "you" ? "admin" : "member", `2026-01-0${at}`);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "you", now);
  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "harness", engine: "codex" });
  await new Promise((r) => setTimeout(r, 5));
  const triage = await agents.createAgent({ workspaceId: "ws", userId: "you", name: "Triage", source: "api" });
  const mine = await agents.ensurePersonalAgent("ws", "you");
  const samsAgent = await agents.ensurePersonalAgent("ws", "sam");
  const userOf = (agentId: string) => (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(agentId) as { user_id: string }).user_id;

  // 1. Assignees for You: people (You first), shared agents with managers, your own agent only.
  const forYou = assigneeCandidates("ws", "you");
  assert.deepEqual(forYou.people.map((p) => [p.name, p.kind]), [["You", "person"], ["Sam Rivera", "person"], ["Alex Chen", "person"]]);
  assert.deepEqual(forYou.sharedAgents.map((a) => [a.name, a.kind, a.note]), [["Builder", "agent", "Managed by Alex Chen"], ["Triage", "agent", "Managed by you"]]);
  assert.equal(forYou.sharedAgents[0].id, userOf(builder.id), "an agent is picked by its member (users) id");
  assert.equal(forYou.mine?.agentId, mine.id);
  assert.equal(forYou.mine?.name, "My agent");
  assert.match(forYou.mine?.note ?? "", /^Codex · on your (Mac|computer)$/);
  const everyone = [...forYou.people, ...forYou.sharedAgents, ...(forYou.mine ? [forYou.mine] : [])];
  assert.equal(everyone.some((c) => c.agentId === samsAgent.id), false, "someone else's personal agent is not an assignee");
  assert.deepEqual(forYou.squads, []);

  // 2. Sam sees Sam's own agent, not yours.
  const forSam = assigneeCandidates("ws", "sam");
  assert.equal(forSam.mine?.agentId, samsAgent.id);
  assert.equal(forSam.people[0].name, "You", "the viewer is listed as You");
  assert.equal(forSam.people.some((p) => p.id === "you" && p.name === "You"), false, "Avery is a name to Sam");

  // 3. @ for You: shared agents, people but not yourself, teammates' personal agents only notify.
  const at = mentionCandidates("ws", "you");
  assert.deepEqual(at.sharedAgents.map((a) => a.name), ["Builder", "Triage"]);
  assert.deepEqual(at.people.map((p) => p.name), ["Sam Rivera", "Alex Chen"]);
  assert.deepEqual(at.personalAgents.map((a) => [a.name, a.note, a.personalOf]), [["Sam’s agent", "Notifies Sam, no run", "sam"]]);

  // 4. A paused shared agent says so; a turned-off one is not offered.
  await removeMember("ws", "alex", "you");
  assert.equal(assigneeCandidates("ws", "you").sharedAgents.find((a) => a.name === "Builder")?.note, "Paused · no manager");
  assert.equal(assigneeCandidates("ws", "you").sharedAgents.find((a) => a.name === "Builder")?.paused, true);
  await agents.updateAgent({ workspaceId: "ws", userId: "you", agentId: triage.id, patch: { enabled: false } });
  assert.equal(assigneeCandidates("ws", "you").sharedAgents.some((a) => a.name === "Triage"), false);

  // 5. The plain member list stays people-only and says so.
  const members = await listMembers("ws");
  assert.ok(members.every((m) => m.kind === "person"));
  assert.equal(members.length, 2, "You and Sam; Alex left");

  closeDb();
  console.log("check-assignee-candidates: pass");
}

main().catch((error) => {
  console.error("check-assignee-candidates: fail -", error instanceof Error ? error.stack : error);
  process.exit(1);
});
