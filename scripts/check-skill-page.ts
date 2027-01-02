// Team › Skills pages (design-final-20261204 p23/04-07). The library lists skills in use first,
// then those turned off, then those on no agent. A skill's page offers the agents it is on and
// the ones the viewer manages; the switch mounts, turns off and turns back on. This computer's
// skill folders are listed read only, with the home folder shortened to ~.
// Run: npx tsx scripts/check-skill-page.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-skill-page-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const hub = await import("../src/lib/runner/hub");
  const skills = await import("../src/lib/org/skills");
  const page = await import("../src/lib/org/skill-page");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"], ["alex", "Alex Chen"], ["rain", "Rain Lam"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  for (const [user, role] of [["owner", "admin"], ["sam", "admin"], ["alex", "member"], ["rain", "member"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }
  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "harness", engine: "codex" });
  const scout = await agents.createAgent({ workspaceId: "ws", userId: "rain", name: "Scout", source: "api" });
  const file = (body: string) => [{ path: "SKILL.md", body }];
  const idle = skills.createSkill("ws", "rain", { name: "Field data QC", description: "Checks sheets", files: file("Check.") });
  const off = skills.createSkill("ws", "alex", { name: "Check licenses", description: "Flags GPL", files: file("Check.") }, [builder.id]);
  const used = skills.createSkill("ws", "alex", { name: "Run the tests", description: "npm test", files: file("Run.") }, [builder.id]);
  skills.setSkillMountEnabled("ws", "alex", builder.id, off.id, false);

  // 1. In use, then off, then on no agent.
  assert.deepEqual(skills.listSkills("ws").map((skill) => skill.name), ["Run the tests", "Check licenses", "Field data QC"]);

  // 2. Rain's view of a skill on Builder: My agent (always mountable), Builder (not hers, switch locked) and Scout, which she manages.
  const view = await page.skillPage("ws", "rain", used.id);
  assert.deepEqual(
    view.agents.map((agent) => [agent.name, agent.mounted, agent.canManage]),
    [["My agent", false, true], ["Builder", true, false], ["Scout", false, true]]
  );
  assert.equal(view.skill.canEdit, false, "Alex made it");
  assert.equal((await page.skillPage("ws", "alex", used.id)).agents.filter((a) => !a.personal).length, 1, "Alex manages no shared agent it is not on");

  // 3. The switch: on mounts, off turns off, on again turns back on; only the manager or an admin.
  skills.setSkillOnAgent("ws", "rain", scout.id, used.id, true);
  assert.deepEqual(skills.agentSkills(scout.id).map((skill) => [skill.name, skill.enabled]), [["Run the tests", true]]);
  skills.setSkillOnAgent("ws", "rain", scout.id, used.id, false);
  assert.deepEqual(skills.agentSkills(scout.id).map((skill) => skill.enabled), [false]);
  skills.setSkillOnAgent("ws", "rain", scout.id, used.id, true);
  assert.deepEqual(skills.agentSkills(scout.id).map((skill) => skill.enabled), [true]);
  assert.throws(() => skills.setSkillOnAgent("ws", "rain", builder.id, idle.id, true), /only on agents you manage/);
  skills.setSkillOnAgent("ws", "owner", builder.id, idle.id, true);
  assert.ok(skills.agentSkills(builder.id).some((skill) => skill.id === idle.id), "an admin may");

  // 4. This computer's skills come from the viewer's runner: plain folders only, home shortened.
  const skill = (name: string, path: string, managed: boolean) => ({ name, path, description: "", scope: "user", managed, updatedAt: "2026-11-12T10:00:00.000Z" });
  await hub.recordRunnerStatus("rain", {
    harnesses: [], models: {}, keyed: [], editModel: null,
    skills: [skill("pdf", "/Users/rain/.agents/skills/pdf/SKILL.md", true), skill("openai-docs", "/home/rain/.codex/skills/openai-docs/SKILL.md", true), skill("plugin-thing", "/Users/rain/.codex/plugins/x/SKILL.md", false)],
  } as never);
  assert.deepEqual(
    (await page.machineSkills("rain")).map(({ name, path, sourceRoot, updatedAt }) => ({ name, path, sourceRoot, updatedAt })),
    [
      { name: "openai-docs", path: "~/.codex/skills/openai-docs", sourceRoot: "~/.codex/skills", updatedAt: "2026-11-12T10:00:00.000Z" },
      { name: "pdf", path: "~/.agents/skills/pdf", sourceRoot: "~/.agents/skills", updatedAt: "2026-11-12T10:00:00.000Z" },
    ]
  );
  assert.deepEqual(await page.machineSkills("sam"), [], "no runner, nothing listed");

  console.log("check-skill-page: ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
