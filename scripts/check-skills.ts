// Workspace skills (agent org decision 9, plan items 21-22; design-final-20261204 p23/04-07).
// Anyone adds a skill; only its creator or a workspace admin changes or deletes it (403 for
// other members). Only an agent's manager mounts a skill on it or turns the mount off. A run
// takes the mounted, turned-on skills as they were when it started: the claimed payload carries
// them, the brief names each SKILL.md, and the run folder holds them under .agents/skills. A mount
// turned off is not in the next run, and its folder leaves the run folder.
// Run: npx tsx scripts/check-skills.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-skills-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const hub = await import("../src/lib/runner/hub");
  const skills = await import("../src/lib/org/skills");
  const run = await import("../src/lib/harness/run-skills");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"], ["alex", "Alex Chen"], ["rain", "Rain Lam"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  for (const [user, role] of [["owner", "admin"], ["sam", "admin"], ["alex", "member"], ["rain", "member"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }
  const project = await lib.createProject({ workspaceId: "ws", name: "Core", createdBy: "owner" });
  await lib.setMembersSeeAllTasks("ws", true);
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "1", ready: true, error: null, hint: null };
  await hub.recordRunnerStatus("alex", { harnesses: [codex], models: {}, skills: [], keyed: [], editModel: null } as never);
  const code = async (fn: () => unknown) => {
    try { await fn(); return 200; } catch (error) { return (error as { status?: number }).status ?? 500; }
  };
  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "harness", engine: "codex" });
  const builderUser = (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(builder.id) as { user_id: string }).user_id;
  const triage = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Triage", source: "harness", engine: "codex" });

  // 1. A member adds a skill. SKILL.md gets the frontmatter harnesses read; the slug names its folder.
  const notes = skills.createSkill("ws", "rain", {
    name: "Write release notes",
    description: "From merged PRs since the last tag",
    files: [
      { path: "SKILL.md", body: "List the PRs merged since the last git tag.\nUse templates/pr_notes.md for the layout." },
      { path: "templates/pr_notes.md", body: "## Added\n## Changed\n## Fixed\n" },
    ],
  });
  assert.equal(notes.slug, "write-release-notes");
  assert.ok(notes.files[0].body.startsWith("---\nname: write-release-notes\ndescription: From merged PRs since the last tag\n---\n"), "frontmatter");
  assert.equal(notes.canEdit, true, "its creator may edit");
  assert.deepEqual(notes.history.map((entry) => entry.kind), ["created"]);

  // 2. Bad input is refused before anything is written.
  const input = (patch: object) => ({ name: "X", description: "d", files: [{ path: "SKILL.md", body: "b" }], ...patch });
  assert.equal(await code(() => skills.createSkill("ws", "rain", input({ files: [{ path: "notes.md", body: "" }] }))), 400, "no SKILL.md");
  assert.equal(await code(() => skills.createSkill("ws", "rain", input({ files: [{ path: "SKILL.md", body: "" }, { path: "../escape.sh", body: "" }] }))), 400, "path outside the skill");
  assert.equal(await code(() => skills.createSkill("ws", "rain", input({ description: "" }))), 400, "a description is required");
  assert.equal(await code(() => skills.createSkill("ws", "alex", input({ name: "Write Release Notes" }))), 409, "same slug twice");
  assert.equal(await code(() => skills.createSkill("ws", builderUser, input({ name: "By an agent" }))), 403, "an agent does not add skills");

  // 3. Only the creator or an admin changes or deletes it.
  const edit = (as: string, note = "") => skills.updateSkill("ws", as, notes.id, {
    name: "Write release notes", description: "From merged PRs since the last tag", note,
    files: [{ path: "SKILL.md", body: "Skip PRs labelled internal." }, { path: "templates/pr_notes.md", body: "## Added\n" }],
  });
  assert.equal(await code(() => edit("alex")), 403, "another member cannot edit");
  assert.equal(await code(() => skills.deleteSkill("ws", "alex", notes.id)), 403, "another member cannot delete");
  assert.equal(skills.getSkill("ws", "alex", notes.id).canEdit, false);
  assert.equal(await code(() => edit("rain", "skipped PRs labelled internal")), 200, "its creator");
  assert.equal(await code(() => edit("sam")), 200, "a co-admin");
  assert.equal(skills.getSkill("ws", "owner", notes.id).history[1].note, "skipped PRs labelled internal");

  // 4. Mounting is the agent manager's call.
  assert.equal(await code(() => skills.mountSkill("ws", "rain", builder.id, notes.id)), 403, "not Rain's agent");
  assert.equal(await code(() => skills.createSkill("ws", "rain", input({ name: "Sneak in" }), [builder.id])), 403, "creating cannot mount on others' agents");
  assert.equal(skills.listSkills("ws").some((skill) => skill.name === "Sneak in"), false, "nothing written when the mount is refused");
  skills.mountSkill("ws", "alex", builder.id, notes.id);
  const tests = skills.createSkill("ws", "alex", { name: "Run the test suite", description: "Runs npm test and reads the failures", files: [{ path: "SKILL.md", body: "Run npm test." }] }, [builder.id]);
  const route = skills.createSkill("ws", "owner", { name: "Route by task kind", description: "How Triage splits work", files: [{ path: "SKILL.md", body: "Split by kind." }] }, [triage.id]);
  assert.equal(await code(() => skills.setSkillMountEnabled("ws", "owner", triage.id, notes.id, true)), 404, "not mounted there");
  assert.deepEqual(skills.agentSkills(builder.id).map((skill) => [skill.slug, skill.enabled]), [["write-release-notes", true], ["run-the-test-suite", true]], "in the order they were mounted (p23/02)");
  assert.deepEqual(skills.listSkills("ws").find((skill) => skill.id === notes.id)?.mounts.map((mount) => mount.agentName), ["Builder"]);
  assert.ok(route.mounts.length === 1);

  // 5. A run of Builder takes its two skills: in the payload, named in the brief, written in the run folder.
  const claim = async (title: string) => {
    db.prepare("UPDATE agent_runs SET status='cancelled' WHERE status IN ('queued','running')").run();
    await lib.createIssue("ws", { title, project: project.key, assigneeIds: [builderUser] }, { kind: "user", userId: "alex", displayName: "Alex Chen" });
    const claimed = await hub.claimRun("alex", AbortSignal.timeout(3000));
    assert.ok(claimed && claimed.payload.kind === "turn", `the computer takes "${title}"`);
    return claimed.payload as import("../src/lib/runner/protocol").TurnPayload;
  };
  const first = await claim("Cut the release");
  assert.deepEqual(first.mountedSkills?.map((skill) => skill.slug), ["run-the-test-suite", "write-release-notes"]);
  assert.ok(first.prompt.system.includes(".agents/skills/write-release-notes/SKILL.md"), "the brief names each SKILL.md");
  assert.ok(first.mountedSkills?.find((skill) => skill.slug === "write-release-notes")?.files.some((file) => file.body.includes("Skip PRs labelled internal")), "the run has the latest saved version");
  const cwd = mkdtempSync(join(tmpdir(), "tacos-skills-run-"));
  fs.mkdirSync(join(cwd, ".agents/skills/someone-elses"), { recursive: true });
  fs.writeFileSync(join(cwd, ".agents/skills/someone-elses/SKILL.md"), "kept");
  const written = run.writeRunSkills(cwd, first.mountedSkills ?? []);
  assert.equal(written.length, 2);
  assert.ok(fs.readFileSync(join(cwd, ".agents/skills/write-release-notes/SKILL.md"), "utf8").startsWith("---\nname: write-release-notes"), "SKILL.md is in the run folder");
  assert.ok(fs.existsSync(join(cwd, ".agents/skills/write-release-notes/templates/pr_notes.md")), "its other files too");

  // 6. Alex turns one mount off: the next run neither carries nor keeps it; other folders stay.
  assert.equal(await code(() => skills.setSkillMountEnabled("ws", "rain", builder.id, notes.id, false)), 403, "only the manager turns it off");
  skills.setSkillMountEnabled("ws", "alex", builder.id, notes.id, false);
  const second = await claim("Cut another release");
  assert.deepEqual(second.mountedSkills?.map((skill) => skill.slug), ["run-the-test-suite"], "the turned-off skill is not in the run");
  assert.ok(!second.prompt.system.includes("write-release-notes"), "nor in the brief");
  run.writeRunSkills(cwd, second.mountedSkills ?? []);
  assert.ok(!fs.existsSync(join(cwd, ".agents/skills/write-release-notes")), "its folder is gone from the run folder");
  assert.ok(fs.existsSync(join(cwd, ".agents/skills/run-the-test-suite/SKILL.md")), "the mounted one stays");
  assert.equal(fs.readFileSync(join(cwd, ".agents/skills/someone-elses/SKILL.md"), "utf8"), "kept", "folders TaCos did not write are left alone");

  // 7. The built-in API loop gets the SKILL.md texts inline; deleting a skill drops its mounts.
  assert.ok(run.skillsInline(skills.skillsForRun(builder.id)).includes("Run npm test."), "inline text for the API loop");
  skills.deleteSkill("ws", "sam", tests.id);
  assert.deepEqual(skills.skillsForRun(builder.id), [], "a deleted skill leaves every run");
  await agents.deleteAgent("ws", "owner", triage.id);
  assert.equal((db.prepare("SELECT count(*) AS n FROM agent_skills WHERE agent_id=?").get(triage.id) as { n: number }).n, 0, "a deleted agent's mounts go");

  console.log("check-skills: pass (403 for other members, mounts by managers only, runs carry and write the mounted skills, a turned-off mount leaves the next run)");
}

main().catch((error) => {
  console.error("check-skills: fail -", error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
