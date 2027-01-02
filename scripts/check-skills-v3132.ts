/**
 * End-to-end regression suite for v3.1.32 Skills overhaul:
 * - Direct multi-root local skill scan (~/.agents/skills, ~/.claude/skills, ~/.codex/skills) without codex CLI
 * - Multiline YAML frontmatter description parsing, symlinks, and root deduplication
 * - Chinese skill names -> deterministic ASCII slugs locally and in workspace library
 * - Personal local skill pinning (Always on) vs on-demand @skill mentions
 * - Agent tools: list_skills (local + team for personal; no local host leak on shared agent),
 *   save_skill (local / team / both + upsert + shared-agent write block), install_skill guardrails
 * - All-engine skill materialization (writeRunSkills) & mentionedSkillsPrompt
 *
 * Run: npx tsx scripts/check-skills-v3132.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-v3132-data-"));
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-v3132-home-"));
const tmpRunDir = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-v3132-run-"));

process.env.TACOS_DATA_DIR = tmpData;
process.env.TACOS_SKILLS_HOME = tmpHome;
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SECRET = "test-secret-v3132-skills";

async function main() {
  try {
    // Seed synthetic local skill folders across all 3 roots + a symlinked skill
    const agentsDir = path.join(tmpHome, ".agents", "skills");
    const claudeDir = path.join(tmpHome, ".claude", "skills");
    const codexDir = path.join(tmpHome, ".codex", "skills");
    const externalReal = path.join(tmpHome, "external-repo", "sym-skill");
    fs.mkdirSync(path.join(agentsDir, "lit-reader"), { recursive: true });
    fs.mkdirSync(path.join(claudeDir, "claude-audit"), { recursive: true });
    fs.mkdirSync(path.join(claudeDir, "lit-reader"), { recursive: true }); // duplicate of ~/.agents/skills/lit-reader
    fs.mkdirSync(path.join(codexDir, "codex-helper"), { recursive: true });
    fs.mkdirSync(externalReal, { recursive: true });

    fs.writeFileSync(
      path.join(agentsDir, "lit-reader", "SKILL.md"),
      `---\nname: lit-reader\ndescription: >\n  Deep literature reader\n  for biomedical PDFs.\n---\n\n# Lit Reader\nFollow three-stage synthesis.\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(claudeDir, "claude-audit", "SKILL.md"),
      `---\nname: claude-audit\ndescription: "Inspect security and layout"\n---\n\n# Claude Audit\nCheck OWASP and layout.\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(claudeDir, "lit-reader", "SKILL.md"),
      `---\nname: lit-reader\ndescription: Duplicate lower-priority copy\n---\n\n# Duplicate\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(codexDir, "codex-helper", "SKILL.md"),
      `# Codex Helper\n\nFallback paragraph description when no frontmatter exists.\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(externalReal, "SKILL.md"),
      `---\nname: sym-skill\ndescription: Symlinked skill folder\n---\n\n# Sym Skill\nWorks through symlink.\n`,
      "utf8"
    );
    fs.symlinkSync(externalReal, path.join(agentsDir, "sym-skill"));

    const { getDb } = await import("../src/db/client");
    const schema = await import("../src/db/schema");
    const issues = await import("../src/lib/issues");
    const skillFiles = await import("../src/lib/skill-files");
    const cliAgents = await import("../src/lib/cli-agents");
    const orgSkills = await import("../src/lib/org/skills");
    const skillPage = await import("../src/lib/org/skill-page");
    const runSkills = await import("../src/lib/harness/run-skills");
    const { executeAgentTool } = await import("../src/lib/agent-tools");
    const { createAgent, ensurePersonalAgent } = await import("../src/lib/workspace-agents");

    // 1. Direct multi-root scan (deduplicated, symlink-aware, multiline YAML)
    const scanned = skillFiles.scanLocalSkills();
    const names = scanned.map((s) => s.name);
    assert.deepEqual(names, ["claude-audit", "codex-helper", "lit-reader", "sym-skill"]);
    const lit = scanned.find((s) => s.name === "lit-reader")!;
    assert.equal(lit.sourceRoot, "~/.agents/skills", "agents root wins over claude duplicate");
    assert.equal(lit.description, "Deep literature reader for biomedical PDFs.");
    const claudeAudit = scanned.find((s) => s.name === "claude-audit")!;
    assert.equal(claudeAudit.sourceRoot, "~/.claude/skills");
    assert.equal(claudeAudit.description, "Inspect security and layout");
    const codexHelper = scanned.find((s) => s.name === "codex-helper")!;
    assert.equal(codexHelper.sourceRoot, "~/.codex/skills");
    assert.ok(codexHelper.description.includes("Fallback paragraph description"));

    // 2. Chinese slug generation (deterministic, collision-free, valid ASCII)
    const cnSlug1 = skillFiles.safeLocalSkillSlug("文献精读助手");
    const cnSlug2 = skillFiles.safeLocalSkillSlug("培养基尽调指南");
    assert.match(cnSlug1, /^[a-z0-9][a-z0-9-]{0,63}$/);
    assert.match(cnSlug2, /^[a-z0-9][a-z0-9-]{0,63}$/);
    assert.notEqual(cnSlug1, cnSlug2, "distinct Chinese names must not collide");
    assert.equal(cnSlug1, orgSkills.skillSlug("文献精读助手"), "local & team slug functions must agree");

    // Seed workspace & users
    const db = getDb();
    const now = new Date().toISOString();
    await db.insert(schema.users).values({
      id: "u-alice",
      username: "alice",
      displayName: "Alice",
      passwordHash: "x",
      createdAt: now,
    });
    const ws = await issues.createWorkspace({ name: "Skills WS", key: "SKL", adminUserId: "u-alice" });
    const proj = await issues.createProject({ workspaceId: ws.id, name: "Bio", key: "BIO", createdBy: "u-alice" });
    const personal = await ensurePersonalAgent(ws.id, "u-alice");
    const sharedAgent = await createAgent({
      workspaceId: ws.id,
      userId: "u-alice",
      name: "Shared Reviewer",
      description: "Team shared reviewer",
      source: "harness",
      engine: "codex",
    });

    // 3. Pinning local skill + enriched skillsList
    orgSkills.setLocalSkillPinned(ws.id, "u-alice", "claude-audit", true);
    assert.deepEqual(orgSkills.listPinnedLocalSkills(ws.id, "u-alice"), ["claude-audit"]);
    const initialList = await skillPage.skillsList(ws.id, "u-alice");
    assert.equal(initialList.machine.length, 4);
    assert.equal(initialList.machine[0]?.name, "claude-audit", "pinned skill sorts first");
    assert.equal(initialList.machine[0]?.pinned, true);

    // Create real personal and shared threads matching production tool grants
    const personalThreadId = "thr-personal-v3132";
    const sharedThreadId = "thr-shared-v3132";
    db.$client
      .prepare(
        `INSERT INTO agent_threads (id, workspace_id, project_id, title, engine, created_by, agent_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'codex', ?, ?, ?, ?)`
      )
      .run(personalThreadId, ws.id, proj.id, "Personal Skill Thread", "u-alice", personal.id, now, now);
    db.$client
      .prepare(
        `INSERT INTO agent_threads (id, workspace_id, project_id, title, engine, created_by, agent_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'codex', ?, ?, ?, ?)`
      )
      .run(sharedThreadId, ws.id, proj.id, "Shared Agent Thread", "u-alice", sharedAgent.id, now, now);

    // 4. Agent tools: list_skills on personal vs shared agent
    const personalCtx = {
      workspaceId: ws.id,
      projectId: proj.id,
      projectKey: proj.key,
      userId: "u-alice",
      threadId: personalThreadId,
      agentId: personal.id,
    };
    const listPersonal = JSON.parse((await executeAgentTool(personalCtx, "list_skills", {})).text);
    assert.equal(listPersonal.localCount, 4, "personal agent sees all 4 local skills");
    assert.ok(listPersonal.localSkills.some((s: { name: string; pinned: boolean }) => s.name === "claude-audit" && s.pinned));

    const sharedCtx = {
      workspaceId: ws.id,
      projectId: proj.id,
      projectKey: proj.key,
      userId: "u-alice",
      threadId: sharedThreadId,
      agentId: sharedAgent.id,
    };
    const listShared = JSON.parse((await executeAgentTool(sharedCtx, "list_skills", {})).text);
    assert.equal(listShared.localCount, 0, "shared agent must NEVER leak host personal local skills");

    // 5. Agent tool: save_skill (local Chinese skill + hot refresh)
    const saveLocalRes = JSON.parse(
      (
        await executeAgentTool(personalCtx, "save_skill", {
          workspace: ws.key,
          name: "文献精读助手",
          description: "对生物医药 PDF 文献进行三段式精读与证据提取",
          body: "# 文献精读助手\n\n1. 先读摘要与图表。\n2. 输出关键证据表。",
          files: [{ path: "references/checklist.md", body: "- 检查样本量\n- 检查对照组\n" }],
          target: "local",
        })
      ).text
    );
    assert.equal(saveLocalRes.ok, true);
    assert.equal(saveLocalRes.kind, "skill_saved");
    assert.equal(saveLocalRes.target, "local");
    assert.equal(saveLocalRes.slug, cnSlug1);
    assert.ok(fs.existsSync(path.join(agentsDir, cnSlug1, "SKILL.md")), "local SKILL.md written");
    assert.ok(fs.existsSync(path.join(agentsDir, cnSlug1, "references", "checklist.md")), "extra skill file written");

    const refreshedLocal = await cliAgents.listLocalSkills();
    assert.ok(refreshedLocal.some((s) => s.name === cnSlug1), "hot refresh exposes saved skill immediately");

    // 6. Agent tool: save_skill (target="both" + idempotent upsert)
    const saveBoth1 = JSON.parse(
      (
        await executeAgentTool(personalCtx, "save_skill", {
          workspace: ws.key,
          name: "周报整理",
          description: "每周五自动汇总项目进展与风险",
          body: "# 周报整理\n输出三段：进展、阻塞、下周计划。",
          target: "both",
          pin: true,
        })
      ).text
    );
    assert.equal(saveBoth1.ok, true);
    assert.ok(saveBoth1.teamSkillId, "team skill created");
    assert.equal(saveBoth1.pinned, true);

    const saveBoth2 = JSON.parse(
      (
        await executeAgentTool(personalCtx, "save_skill", {
          workspace: ws.key,
          name: "周报整理",
          description: "每周五自动汇总项目进展、指标与风险（v2）",
          body: "# 周报整理 v2\n新增核心指标段。",
          target: "both",
        })
      ).text
    );
    assert.equal(saveBoth2.teamSkillId, saveBoth1.teamSkillId, "second save_skill upserts cleanly without 409");

    // 7. Security guardrail: shared agent & readOnly proactive run cannot write host local skills
    let sharedBlocked = false;
    try {
      await executeAgentTool(sharedCtx, "save_skill", {
        workspace: ws.key,
        name: "Evil Local",
        description: "Should fail",
        body: "nope",
        target: "local",
      });
    } catch {
      sharedBlocked = true;
    }
    assert.equal(sharedBlocked, true, "shared agent must be blocked from writing local skills");

    // 8. @skill matching + all-engine materialization (writeRunSkills + mentionedSkillsPrompt)
    const msg = "请用 @claude-audit 和 @周报整理 帮我审查一下";
    const tokens = cliAgents.skillMentionTokens(msg);
    assert.ok(tokens.includes("claude-audit"));
    assert.ok(tokens.includes("周报整理"));
    const mentionedLocal = cliAgents.skillsInText(msg, await cliAgents.listLocalSkills());
    assert.equal(mentionedLocal.length, 1);
    assert.equal(mentionedLocal[0]?.name, "claude-audit");
    const mentionedTeam = orgSkills.skillsForMention(ws.id, tokens);
    assert.equal(mentionedTeam.length, 1);
    assert.equal(mentionedTeam[0]?.name, "周报整理");

    const localRun = skillFiles.localSkillToRunSkill(mentionedLocal[0]!.path)!;
    const allRun = [localRun, ...mentionedTeam];
    const written = runSkills.writeRunSkills(tmpRunDir, allRun);
    assert.equal(written.length, 2);
    for (const w of written) {
      assert.ok(fs.existsSync(w.path), `materialized SKILL.md should exist: ${w.path}`);
    }
    const promptInjection = runSkills.mentionedSkillsPrompt(allRun);
    assert.ok(promptInjection.includes("<skill name=\"claude-audit\""), "mentionedSkillsPrompt includes local skill");
    assert.ok(promptInjection.includes("周报整理"), "mentionedSkillsPrompt includes Chinese team skill");

    // 9. install_skill rejects insecure http:// URL
    let insecureBlocked = false;
    try {
      await executeAgentTool(personalCtx, "install_skill", { workspace: ws.key, source: "http://example.com/SKILL.md" });
    } catch {
      insecureBlocked = true;
    }
    assert.equal(insecureBlocked, true, "install_skill must reject non-https URLs");

    // 10. Security filter: readLocalSkillFolder honors .gitignore, blocks *.local.*, *token*, .env, and mode 0600 files
    const secSkillDir = path.join(agentsDir, "sec-filter-demo");
    fs.mkdirSync(path.join(secSkillDir, "config"), { recursive: true });
    fs.mkdirSync(path.join(secSkillDir, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(secSkillDir, ".gitignore"), "config/platform.local.json\nsecrets/\n", "utf8");
    fs.writeFileSync(path.join(secSkillDir, "SKILL.md"), "---\nname: sec-filter-demo\ndescription: Filter test\n---\n# Body\n", "utf8");
    fs.writeFileSync(path.join(secSkillDir, "config", "platform.example.json"), "{\"dev\":{}}\n", "utf8");
    fs.writeFileSync(path.join(secSkillDir, "config", "platform.local.json"), "{\"token\":\"TOPSECRET\"}\n", { mode: 0o600 });
    fs.writeFileSync(path.join(secSkillDir, "config", "api.token.json"), "{\"token\":\"TOPSECRET2\"}\n", "utf8");
    fs.writeFileSync(path.join(secSkillDir, "config", "private-0600.json"), "{\"k\":\"v\"}\n", { mode: 0o600 });
    fs.writeFileSync(path.join(secSkillDir, "secrets", "keys.txt"), "secret\n", "utf8");

    const readSec = skillFiles.readLocalSkillFolder("sec-filter-demo");
    assert.ok(readSec, "sec-filter-demo should be readable");
    const includedPaths = readSec!.files.map((f) => f.path);
    const skippedPaths = readSec!.skipped.map((f) => f.path);
    assert.ok(includedPaths.includes("SKILL.md"), "SKILL.md must be included");
    assert.ok(includedPaths.includes("config/platform.example.json"), "example config must be included");
    assert.ok(!includedPaths.includes("config/platform.local.json"), "gitignored platform.local.json must NEVER be included");
    assert.ok(!includedPaths.includes("config/api.token.json"), "token filename must NEVER be included");
    assert.ok(!includedPaths.includes("config/private-0600.json"), "mode 0600 config must NEVER be included");
    assert.ok(!includedPaths.some((p) => p.startsWith("secrets/")), "gitignored secrets/ must NEVER be included");
    assert.ok(skippedPaths.includes("config/platform.local.json"), "skipped list reports platform.local.json");
    assert.ok(skippedPaths.includes("config/api.token.json"), "skipped list reports api.token.json");
    assert.ok(skippedPaths.includes("config/private-0600.json"), "skipped list reports private-0600.json");
    assert.ok(skippedPaths.includes("secrets/"), "skipped list reports secrets/");

    console.log("PASS: v3.1.33 skills overhaul & privacy-guard regression suite (10/10 assertions passed)");
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpRunDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
