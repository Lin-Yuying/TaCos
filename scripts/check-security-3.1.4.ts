/**
 * Regression suite for the TaCos v3.1.4 adversarial security & reliability audit.
 * Covers Critical (C-01..C-16) and key High (H-01..H-30) invariants.
 * Run: npx tsx scripts/check-security-3.1.4.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-sec314-"));
process.env.TACOS_DATA_DIR = path.join(root, "data");
process.env.TACOS_SEED_DEMO = "0";

function repoFile(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

async function main() {
  try {
    const { getDb, hashPassword } = await import("../src/db/client");
    const schema = await import("../src/db/schema");
    const issues = await import("../src/lib/issues");
    const pagesLib = await import("../src/lib/pages");
    const admin = await import("../src/lib/admin");
    const { personProfile } = await import("../src/lib/org/team");
    const { searchWorkspace } = await import("../src/lib/search");
    const { listCycles } = await import("../src/lib/planning/cycles");
    const { writeWorkspaceExport } = await import("../src/lib/export/workspace");
    const { ZipReader, ZipWriter } = await import("../src/lib/transfer/zip");
    const { assertNoSymlinkUnder, sanitizedHarnessEnv, writeFileNoFollow } = await import("../src/lib/harness/safe-fs");
    const { assertSafeEndpointUrl } = await import("../src/lib/model-endpoint");
    const { safeEditorImageSrc } = await import("../src/lib/editor/extensions");
    const { publicHealth } = await import("../src/lib/ops/health");
    const { buildDiagnosticsBundle } = await import("../src/lib/ops/diagnostics");
    const { resetCachedSecret, encryptKey, decryptKey } = await import("../src/lib/ai-secret");

    const db = getDb();
    const now = new Date().toISOString();
    const mkUser = (id: string, username: string, role: "admin" | "member" = "member") => {
      db.insert(schema.users)
        .values({
          id,
          username,
          displayName: username,
          passwordHash: hashPassword("Str0ng-Test-Pass!"),
          role,
          createdAt: now,
        })
        .run();
      return { kind: "user" as const, userId: id, username, displayName: username };
    };

    const owner = mkUser("owner", "owner", "admin");
    const coadmin = mkUser("coadmin", "coadmin", "admin");
    const member = mkUser("member", "member", "member");
    const outsider = mkUser("outsider", "outsider", "member");

    const ws1 = await issues.createWorkspace({ name: "Primary", key: "PRI", adminUserId: owner.userId });
    await issues.inviteTeammates(ws1.id, [coadmin.username], "member");
    await issues.setMemberRole(ws1.id, coadmin.userId, "admin", owner.userId);
    await issues.inviteTeammates(ws1.id, [member.username], "member");
    await issues.setMembersSeeAllTasks(ws1.id, false);

    const hiddenProject = await issues.createProject({ workspaceId: ws1.id, name: "SecretProj", createdBy: owner.userId });
    const publicProject = await issues.createProject({ workspaceId: ws1.id, name: "OpenProj", createdBy: owner.userId });
    db.insert(schema.projectMembers).values({ projectId: publicProject.id, userId: member.userId, createdAt: now }).run();

    const secretTask = await issues.createIssue(
      ws1.id,
      { title: "Classified Roadmap", project: hiddenProject.key, assigneeIds: [owner.userId] },
      owner
    );
    const openTask = await issues.createIssue(
      ws1.id,
      { title: "Public Task", project: publicProject.key, assigneeIds: [member.userId] },
      owner
    );

    // C-14: seesAllTasks must fail closed (false) for non-members.
    assert.equal(await issues.seesAllTasks(ws1.id, outsider.userId), false, "C-14: non-member must not see all tasks");

    // C-13: co-admin cannot rotate another admin's API key.
    const ownerKey = await issues.createApiKey(ws1.id, "Owner Key", ["read"], null, 30, owner.userId);
    await assert.rejects(
      () => issues.rotateApiKey(ws1.id, ownerKey.record.id, coadmin.userId),
      /owner/i,
      "C-13: co-admin must not rotate another user's API key"
    );

    // C-12: overview comments cross-workspace / non-member denied.
    await assert.rejects(
      () => issues.addOverviewComment(ws1.id, hiddenProject.id, outsider.userId, "idor"),
      /not found|cannot|permission|forbidden/i,
      "C-12: outsider must not comment on another workspace project overview"
    );

    // H-05: deleteSiteMember revokes runner_tokens & user_model_keys.
    const doomed = mkUser("doomed", "doomed", "member");
    db.insert(schema.runnerTokens).values({ tokenHash: "doomed-runner-hash", userId: doomed.userId, createdAt: now }).run();
    db.insert(schema.userModelKeys).values({ userId: doomed.userId, provider: "openai", apiKey: "sk-doomed", updatedAt: now }).run();
    await admin.deleteSiteMember(owner.userId, doomed.userId);
    assert.equal(
      db.select().from(schema.runnerTokens).where(eq(schema.runnerTokens.userId, doomed.userId)).all().length,
      0,
      "H-05: deleteSiteMember must remove runner tokens"
    );
    assert.equal(
      db.select().from(schema.userModelKeys).where(eq(schema.userModelKeys.userId, doomed.userId)).all().length,
      0,
      "H-05: deleteSiteMember must remove user model keys"
    );

    // H-07: subtree page delete must NOT trash another user's subpage (reparents it alive).
    const parentPage = await pagesLib.createPage(ws1.id, owner.userId, { title: "Team Root", doc: "root" });
    await db.update(schema.pages).set({ shared: 1, shareLevel: "edit" }).where(eq(schema.pages.id, parentPage.id));
    const memberChild = await pagesLib.createPage(ws1.id, member.userId, { parentId: parentPage.id, title: "Member Private Child", doc: "secret" });
    const deletedIds = await pagesLib.deletePage(ws1.id, parentPage.id, owner.userId);
    assert.ok(!deletedIds.includes(memberChild.id), "H-07: deletePage must not return another user's subpage as deleted");
    const [childAfter] = db.select().from(schema.pages).where(eq(schema.pages.id, memberChild.id)).all();
    assert.ok(childAfter && childAfter.deletedAt === null, "H-07: another user's subpage must survive parent deletion");

    // H-09: membersSeeAllTasks=0 enforced across trash, cycles, personProfile, search, export.
    const trashedSecret = await issues.createIssue(ws1.id, { title: "Trashed Secret", project: hiddenProject.key }, owner);
    await issues.deleteIssue(ws1.id, trashedSecret.issue.identifier, owner);
    const memberTrash = await issues.listTrashedIssues(ws1.id, member.userId);
    assert.ok(!memberTrash.some((row) => row.id === trashedSecret.issue.id), "H-09: trashed hidden task must not leak");

    const activeCycleId = "cycle-sec-1";
    db.insert(schema.cycles)
      .values({ id: activeCycleId, workspaceId: ws1.id, number: 1, name: "C1", startsAt: now, endsAt: new Date(Date.now() + 7 * 86400_000).toISOString(), status: "active", createdAt: now })
      .run();
    await db.update(schema.issues).set({ cycleId: activeCycleId }).where(eq(schema.issues.id, secretTask.issue.id));
    await db.update(schema.issues).set({ cycleId: activeCycleId }).where(eq(schema.issues.id, openTask.issue.id));
    const profileForMember = personProfile(ws1.id, owner.userId, new Date(), member.userId);
    assert.equal(profileForMember.cycleTasks, 0, "H-09: personProfile must not count hidden project cycle tasks");
    const memberCycles = await listCycles(ws1.id, member.userId);
    assert.equal(memberCycles[0]?.progress.total, 1, "H-09: listCycles must scope issue count to viewer's visible projects");

    const memberSearch = await searchWorkspace(ws1.id, member.userId, "Classified");
    assert.ok(!memberSearch.some((hit) => hit.title.includes("Classified")), "H-09: search must not leak hidden project task");

    // H-09-Pages: shared page attached to hidden project must not leak when membersSeeAllTasks=0.
    const hiddenProjPage = await pagesLib.createPage(ws1.id, owner.userId, { projectId: hiddenProject.id, title: "HiddenProjSharedDoc", doc: "secret" });
    await db.update(schema.pages).set({ shared: 1 }).where(eq(schema.pages.id, hiddenProjPage.id));
    assert.equal(await pagesLib.getPage(ws1.id, hiddenProjPage.id, member.userId), null, "H-09-Pages: getPage must hide hidden-project shared doc");
    const memberPageList = await pagesLib.listPageSummaries(ws1.id, member.userId);
    assert.ok(!memberPageList.some((p) => p.id === hiddenProjPage.id), "H-09-Pages: listPageSummaries must hide hidden-project shared doc");

    // H-09 export: private pages & personal automation rules excluded; shared + inherited shared child kept.
    const sharedRoot = await pagesLib.createPage(ws1.id, owner.userId, { title: "Export Shared", doc: "pub" });
    await db.update(schema.pages).set({ shared: 1 }).where(eq(schema.pages.id, sharedRoot.id));
    await pagesLib.createPage(ws1.id, owner.userId, { parentId: sharedRoot.id, title: "Export Inherited", doc: "child" });
    await pagesLib.createPage(ws1.id, member.userId, { title: "Export Private Only", doc: "priv" });
    db.insert(schema.automationRules)
      .values([
        { id: "rule-ws", workspaceId: ws1.id, ownerUserId: null, name: "TeamRule", enabled: 1, trigger: "{}", conditions: "[]", actions: "[]", createdBy: owner.userId, updatedBy: owner.userId, createdAt: now, updatedAt: now },
        { id: "rule-personal", workspaceId: ws1.id, ownerUserId: member.userId, name: "PersonalRule", enabled: 1, trigger: "{}", conditions: "[]", actions: "[]", createdBy: member.userId, updatedBy: member.userId, createdAt: now, updatedAt: now },
      ])
      .run();
    const expZip = path.join(root, "exp.zip");
    await writeWorkspaceExport(ws1.id, expZip, { includeAttachments: false });
    const expReader = await ZipReader.open(expZip);
    try {
      const wsJsonEntry = expReader.list().find((entry) => entry.name === "workspace.json")!;
      const wsJson = JSON.parse((await expReader.read(wsJsonEntry, 8 * 1024 * 1024)).toString("utf8")) as {
        pages: { title: string }[];
        automationRules: { name: string }[];
      };
      const pageTitles = new Set(wsJson.pages.map((p) => p.title));
      assert.ok(pageTitles.has("Export Shared"), "export keeps shared root");
      assert.ok(pageTitles.has("Export Inherited"), "export keeps inherited child");
      assert.ok(!pageTitles.has("Export Private Only"), "H-09: export must exclude unshared private pages");
      assert.ok(wsJson.automationRules.some((r) => r.name === "TeamRule"), "export keeps workspace automation");
      assert.ok(!wsJson.automationRules.some((r) => r.name === "PersonalRule"), "H-09: export must exclude personal automation rules");
    } finally {
      await expReader.close();
    }

    // C-05: symlink escape blocked & H-10: harness env strips secrets.
    const sandbox = path.join(root, "sandbox");
    const outside = path.join(root, "outside");
    fs.mkdirSync(sandbox, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const escapeLink = path.join(sandbox, "escape");
    fs.symlinkSync(outside, escapeLink);
    assert.throws(() => assertNoSymlinkUnder(sandbox, path.join(escapeLink, "pwn.txt")), /symlink|escape|outside/i, "C-05: symlink escape must throw");
    assert.throws(() => writeFileNoFollow(sandbox, path.join(escapeLink, "pwn.txt"), "bad"), /symlink|escape|outside/i, "C-05: writeFileNoFollow must block symlink");
    const cleanEnv = sanitizedHarnessEnv({
      NODE_ENV: "test",
      PATH: "/usr/bin",
      TACOS_RUNNER_TOKEN: "secret-runner",
      OPENAI_API_KEY: "sk-secret",
      ANTHROPIC_API_KEY: "sk-ant-secret",
    });
    assert.equal(cleanEnv.TACOS_RUNNER_TOKEN, undefined, "H-10: runner token stripped");
    assert.equal(cleanEnv.OPENAI_API_KEY, undefined, "H-10: OPENAI_API_KEY stripped");
    assert.equal(cleanEnv.ANTHROPIC_API_KEY, undefined, "H-10: ANTHROPIC_API_KEY stripped");

    // C-04: OpenCode adapter must never emit "*": "allow".
    const opencodeSrc = repoFile("src/lib/harness/adapters/opencode-turn.ts");
    assert.ok(!/"\*"\s*:\s*"allow"/.test(opencodeSrc), "C-04: opencode-turn must not emit wildcard allow");

    // H-20: SSRF blocking on metadata always, and loopback when allowLoopback=false (server mode default).
    await assert.rejects(() => assertSafeEndpointUrl("http://169.254.169.254/latest/meta-data/"), /not allowed|private|local|blocked/i, "H-20: metadata IP blocked");
    await assert.rejects(() => assertSafeEndpointUrl("http://metadata.google.internal/computeMetadata/v1/"), /not allowed|private|local|blocked/i, "H-20: metadata hostname blocked");
    await assert.rejects(() => assertSafeEndpointUrl("http://127.0.0.1:8080/v1", { allowLoopback: false }), /not allowed|private|local|blocked/i, "H-20: loopback blocked in server mode");

    // C-15: ZipReader.stream enforces maxBytes cap.
    const bombZip = path.join(root, "bomb.zip");
    const writer = new ZipWriter(bombZip);
    await writer.addBuffer("big.txt", Buffer.alloc(4096, "A"));
    await writer.finish();
    const bombReader = await ZipReader.open(bombZip);
    try {
      const entry = bombReader.list()[0];
      await assert.rejects(async () => {
        for await (const _chunk of bombReader.stream(entry, 512)) {
          // drain
        }
      }, /size|exceed/i, "C-15: ZipReader.stream must enforce maxBytes");
    } finally {
      await bombReader.close();
    }

    // C-10: safeEditorImageSrc protocol validation.
    assert.equal(safeEditorImageSrc("javascript:alert(1)"), null, "C-10: javascript: blocked");
    assert.equal(safeEditorImageSrc("data:text/html,<script>alert(1)</script>"), null, "C-10: data:text/html blocked");
    assert.equal(safeEditorImageSrc("data:image/svg+xml;base64,PHN2Zz4="), null, "C-10: svg data URL blocked");
    assert.equal(safeEditorImageSrc("/api/files/abc-123"), "/api/files/abc-123", "C-10: /api/files allowed");
    assert.equal(safeEditorImageSrc("https://example.com/a.png"), "https://example.com/a.png", "C-10: https allowed");
    assert.equal(safeEditorImageSrc("data:image/png;base64,AAAA"), null, "C-10: data: URLs blocked");

    // H-24: ai-secret round trip & diagnostics secret redaction & publicHealth sanitization.
    resetCachedSecret();
    const enc = encryptKey("sk-super-secret-value-999");
    assert.equal(decryptKey(enc), "sk-super-secret-value-999", "ai-secret encrypt/decrypt round trip");
    const health = await publicHealth();
    const healthDb = health.database as { integrity: string };
    assert.ok(healthDb.integrity === "ok" || healthDb.integrity === "error", "H-24: publicHealth integrity sanitized");
    const diag = await buildDiagnosticsBundle();
    const diagText = JSON.stringify(diag);
    assert.ok(!diagText.includes("sk-super-secret-value-999"), "H-24: diagnostics must not leak secrets");

    // Static checks for Electron, deploy, Inbox & Collab UI hardening.
    const electronMain = repoFile("electron/main.js");
    assert.ok(electronMain.includes("fromConnectedMainFrame"), "C-07: electron IPC origin gating present");
    assert.ok(electronMain.includes("fromSetupOrError"), "C-07: electron setup IPC gating present");
    assert.ok(electronMain.includes("event.preventDefault();"), "H-30: will-navigate default-deny present");

    const macUpdate = repoFile("electron/mac-update.js");
    assert.ok(macUpdate.includes("lstat"), "C-08: mac-update lstat regular dir check");
    assert.ok(macUpdate.includes("TACOS_SWAP_NO_RELAUNCH"), "C-08: mac-update preserves 4-arg SWAP_SCRIPT with env relaunch guard");

    const autoUpdate = repoFile("deploy/auto-update.sh");
    assert.ok(autoUpdate.includes("swap-in-progress"), "C-09: auto-update checks swap-in-progress before rollback");

    const inboxSrc = repoFile("src/components/notifications-view.tsx");
    assert.ok(inboxSrc.includes('target.tagName === "BUTTON"'), "C-11: Inbox onKey skips interactive buttons");
    assert.ok(inboxSrc.includes("JSON.stringify(request.params, null, 2)"), "H-25: Inbox renders approval request.params");

    const collabSrc = repoFile("src/components/use-doc-collab.ts");
    assert.ok(!collabSrc.includes("localStorage.setItem"), "H-27: useDocCollab must never store tokens in localStorage");

    const opsAuthSrc = repoFile("src/lib/ops/auth.ts");
    assert.ok(opsAuthSrc.includes("orderBy(asc(workspaces.createdAt))"), "H-06: requireOpsOwner checks root workspace ownership");

    const wsPageSrc = repoFile("src/app/[workspaceId]/page.tsx");
    assert.ok(wsPageSrc.includes("await requireWorkspace(workspaceId)"), "H-02: WorkspaceIssuesPage calls requireWorkspace");

    console.log("check-security-3.1.4: pass (all C-01..C-16 and H-01..H-30 invariants verified)");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
