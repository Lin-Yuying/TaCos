/**
 * Controlled A/B library & static security probe suite (`对照实验`).
 * Runs identical probes inside isolated child processes against:
 *   - Control (untouched v3.1.4): /Volumes/Storage/tacos-shots/impl-agent-org/release-wt
 *   - Treatment (fixed branch):   /Volumes/Storage/TaCos-audit-fix
 *
 * Usage:
 *   npx tsx scripts/audit-verify/ab-lib-and-routes.ts
 *   npx tsx scripts/audit-verify/ab-lib-and-routes.ts --target <repo-dir> --worker
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CONTROL_DIR = "/Volumes/Storage/tacos-shots/impl-agent-org/release-wt";
const TREATMENT_DIR = "/Volumes/Storage/TaCos-audit-fix";

type ProbeResult = {
  id: string;
  title: string;
  status: "VULNERABLE" | "FIXED" | "ERROR";
  detail: string;
};

function readIfExists(repo: string, rel: string): string {
  const full = path.join(repo, rel);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
}

async function importFrom<T = Record<string, unknown>>(repo: string, rel: string): Promise<T> {
  return (await import(pathToFileURL(path.join(repo, rel)).href)) as T;
}

async function runWorker(target: string): Promise<ProbeResult[]> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-ab-lib-"));
  process.env.TACOS_DATA_DIR = path.join(root, "data");
  process.env.TACOS_SEED_DEMO = "0";
  const results: ProbeResult[] = [];

  const record = async (id: string, title: string, fn: () => Promise<{ fixed: boolean; detail: string }>) => {
    try {
      const out = await fn();
      results.push({ id, title, status: out.fixed ? "FIXED" : "VULNERABLE", detail: out.detail });
    } catch (err) {
      results.push({ id, title, status: "ERROR", detail: err instanceof Error ? err.message : String(err) });
    }
  };

  try {
    // Load DB & core modules from the target repo
    const dbMod = await importFrom<{ getDb: () => any; hashPassword: (p: string) => string }>(target, "src/db/client.ts");
    const schema = await importFrom<any>(target, "src/db/schema.ts");
    const issues = await importFrom<any>(target, "src/lib/issues.ts");
    const pagesLib = await importFrom<any>(target, "src/lib/pages.ts");
    const admin = await importFrom<any>(target, "src/lib/admin.ts");
    const { searchWorkspace } = await importFrom<any>(target, "src/lib/search.ts");
    const { writeWorkspaceExport } = await importFrom<any>(target, "src/lib/export/workspace.ts");
    const { ZipReader, ZipWriter } = await importFrom<any>(target, "src/lib/transfer/zip.ts");
    const { publicHealth } = await importFrom<any>(target, "src/lib/ops/health.ts");
    const { eq } = await import("drizzle-orm");

    const db = dbMod.getDb();
    const now = new Date().toISOString();
    const mkUser = (id: string, username: string, role: "admin" | "member" = "member") => {
      db.insert(schema.users)
        .values({ id, username, displayName: username, passwordHash: dbMod.hashPassword("Str0ng-Pass-123!"), role, createdAt: now })
        .run();
      return { kind: "user" as const, userId: id, username, displayName: username };
    };

    const owner = mkUser("owner", "owner", "admin");
    const coadmin = mkUser("coadmin", "coadmin", "admin");
    const member = mkUser("member", "member", "member");
    const outsider = mkUser("outsider", "outsider", "member");

    const ws1 = await issues.createWorkspace({ name: "Primary", key: "PRI", adminUserId: owner.userId });
    await issues.inviteMember(ws1.id, coadmin.username);
    await issues.setMemberRole(ws1.id, coadmin.userId, "admin", owner.userId);
    await issues.inviteMember(ws1.id, member.username);
    await issues.setMembersSeeAllTasks(ws1.id, false);

    const hiddenProject = await issues.createProject({ workspaceId: ws1.id, name: "Hidden", createdBy: owner.userId });
    const publicProject = await issues.createProject({ workspaceId: ws1.id, name: "Open", createdBy: owner.userId });
    db.insert(schema.projectMembers).values({ projectId: publicProject.id, userId: member.userId, createdAt: now }).run();

    const secretTask = await issues.createIssue(
      ws1.id,
      { title: "TopSecretItem", project: hiddenProject.key, assigneeIds: [owner.userId] },
      owner
    );
    const openTask = await issues.createIssue(
      ws1.id,
      { title: "PublicItem", project: publicProject.key, assigneeIds: [member.userId] },
      owner
    );

    const wsOpen = await issues.createWorkspace({ name: "OpenWS", key: "OPN", adminUserId: owner.userId });
    // 1. C-14: seesAllTasks fail-open for non-member (on workspace with default membersSeeAllTasks=1)
    await record("C-14", "seesAllTasks non-member fail-closed", async () => {
      const allowed = await issues.seesAllTasks(wsOpen.id, outsider.userId);
      return { fixed: allowed === false, detail: `seesAllTasks(outsider)=${String(allowed)}` };
    });

    // 2. C-13: co-admin rotateApiKey escalation
    await record("C-13", "Co-admin rotateApiKey owner escalation blocked", async () => {
      const ownerKey = await issues.createApiKey(ws1.id, "OwnerKey", ["read"], null, 30, owner.userId);
      try {
        await issues.rotateApiKey(ws1.id, ownerKey.record.id, coadmin.userId);
        return { fixed: false, detail: "co-admin rotated owner's API key" };
      } catch (err) {
        return { fixed: true, detail: `blocked: ${err instanceof Error ? err.message : String(err)}` };
      }
    });

    // 3. C-12: Overview comment cross-workspace / outsider IDOR
    await record("C-12", "Overview comment outsider IDOR blocked", async () => {
      try {
        await issues.addOverviewComment(ws1.id, hiddenProject.id, outsider.userId, { body: "idor", quote: "" });
        return { fixed: false, detail: "outsider posted overview comment" };
      } catch (err) {
        return { fixed: true, detail: `blocked: ${err instanceof Error ? err.message : String(err)}` };
      }
    });

    // 4. C-04: OpenCode "*": "allow"
    await record("C-04", "OpenCode no wildcard '*': 'allow'", async () => {
      const src = readIfExists(target, "src/lib/harness/adapters/opencode-turn.ts");
      const hasWildcard = /"\*"\s*:\s*"allow"/.test(src);
      return { fixed: !hasWildcard, detail: hasWildcard ? 'found "*": "allow"' : 'no wildcard allow' };
    });

    // 5. C-05: Persistent cwd symlink escape guard
    await record("C-05", "safe-fs assertNoSymlinkUnder blocks symlink escape", async () => {
      const full = path.join(target, "src/lib/harness/safe-fs.ts");
      if (!fs.existsSync(full)) return { fixed: false, detail: "safe-fs.ts missing" };
      const safeFs = await importFrom<any>(target, "src/lib/harness/safe-fs.ts");
      const sandbox = path.join(root, "sandbox");
      const outside = path.join(root, "outside");
      fs.mkdirSync(sandbox, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });
      const link = path.join(sandbox, "escape");
      fs.symlinkSync(outside, link);
      try {
        safeFs.assertNoSymlinkUnder(sandbox, path.join(link, "x.txt"));
        return { fixed: false, detail: "symlink path was allowed" };
      } catch (err) {
        return { fixed: true, detail: `blocked: ${err instanceof Error ? err.message : String(err)}` };
      }
    });

    // 6. C-07: Electron IPC origin gating
    await record("C-07", "Electron IPC origin/frame gating", async () => {
      const src = readIfExists(target, "electron/main.js");
      const gated = src.includes("fromConnectedMainFrame") && src.includes("fromSetupOrError");
      return { fixed: gated, detail: gated ? "IPC gated by frame+origin" : "IPC handlers unscoped" };
    });

    // 7. C-08: macOS codesign stderr + lstat + safe archive regex
    await record("C-08", "macOS codesign stderr & mac-update lstat", async () => {
      const upd = readIfExists(target, "electron/updater.js");
      const mac = readIfExists(target, "electron/mac-update.js");
      const ok = upd.includes("/usr/bin/codesign") && mac.includes("lstat") && mac.includes("TACOS_SWAP_NO_RELAUNCH");
      return { fixed: ok, detail: ok ? "codesign + lstat + env flag present" : "missing codesign/lstat hardening" };
    });

    // 8. C-09: auto-update.sh swap-in-progress guard
    await record("C-09", "auto-update.sh guards rollback with swap-in-progress", async () => {
      const src = readIfExists(target, "deploy/auto-update.sh");
      const ok = src.includes("swap-in-progress");
      return { fixed: ok, detail: ok ? "checks swap-in-progress before rollback" : "unconditional rollback on failure" };
    });

    // 9. C-10: Editor image protocol check & plain-text paste
    await record("C-10", "DocumentImage XSS protocol check & plain-text paste", async () => {
      const ext = readIfExists(target, "src/lib/editor/extensions.ts");
      const ed = readIfExists(target, "src/components/document-editor.tsx");
      const ok = ext.includes("safeEditorImageSrc") && ed.includes("safeEditorImageSrc(contextAt.image)") && !ed.includes("insertContent(text)");
      return { fixed: ok, detail: ok ? "safeEditorImageSrc + typed text paste" : "unvalidated download / raw HTML paste" };
    });

    // 10. C-11: Inbox Enter hijack
    await record("C-11", "Inbox onKey skips buttons & no bare Enter auto-approve", async () => {
      const src = readIfExists(target, "src/components/notifications-view.tsx");
      const skipsBtn = src.includes('target.tagName === "BUTTON"');
      const hijacks = /if\s*\(card\?\.kind === "approval" && card\.cards\[0\]\)\s*void answer/.test(src);
      return { fixed: skipsBtn && !hijacks, detail: skipsBtn && !hijacks ? "buttons skipped, Enter won't approve" : "Enter hijacks Deny -> Allow" };
    });

    // 11. C-15: ZipReader.stream maxBytes enforcement
    await record("C-15", "ZipReader.stream enforces maxBytes cap", async () => {
      const z = path.join(root, "bomb.zip");
      const w = new ZipWriter(z);
      await w.addBuffer("big.txt", Buffer.alloc(4096, "Z"));
      await w.finish();
      const r = await ZipReader.open(z);
      try {
        const entry = r.list()[0];
        let total = 0;
        try {
          for await (const chunk of r.stream(entry, 512)) total += chunk.length;
          return { fixed: false, detail: `unbounded stream yielded ${total} bytes (cap 512)` };
        } catch (err) {
          return { fixed: true, detail: `blocked at cap: ${err instanceof Error ? err.message : String(err)}` };
        }
      } finally {
        await r.close();
      }
    });

    // 12. H-05: deleteSiteMember revokes runner_tokens & user_model_keys
    await record("H-05", "deleteSiteMember revokes runner tokens & model keys", async () => {
      const doomed = mkUser("doomed", "doomed", "member");
      db.insert(schema.runnerTokens).values({ tokenHash: "doomed-rt", userId: doomed.userId, createdAt: now }).run();
      db.insert(schema.userModelKeys).values({ userId: doomed.userId, provider: "openai", apiKey: "sk-doomed", updatedAt: now }).run();
      await admin.deleteSiteMember(owner.userId, doomed.userId);
      const rt = db.select().from(schema.runnerTokens).where(eq(schema.runnerTokens.userId, doomed.userId)).all().length;
      const mk = db.select().from(schema.userModelKeys).where(eq(schema.userModelKeys.userId, doomed.userId)).all().length;
      return { fixed: rt === 0 && mk === 0, detail: `leftover runner_tokens=${rt}, model_keys=${mk}` };
    });

    // 13. H-06: requireOpsOwner checks root workspace ownership
    await record("H-06", "requireOpsOwner blocks throwaway-workspace owner", async () => {
      const src = readIfExists(target, "src/lib/ops/auth.ts");
      const ok = src.includes("orderBy(asc(workspaces.createdAt))");
      return { fixed: ok, detail: ok ? "verifies earliest root workspace owner" : "any workspace owner allowed" };
    });

    // 14. H-07: deletePage must not delete another user's subpage
    await record("H-07", "deletePage preserves non-owned subpage", async () => {
      const parentPage = await pagesLib.createPage(ws1.id, owner.userId, { title: "Root", doc: "r" });
      await db.update(schema.pages).set({ shared: 1, shareLevel: "edit" }).where(eq(schema.pages.id, parentPage.id));
      const childPage = await pagesLib.createPage(ws1.id, member.userId, { parentId: parentPage.id, title: "MemberSub", doc: "s" });
      const deleted = await pagesLib.deletePage(ws1.id, parentPage.id, owner.userId);
      const [childAfter] = db.select().from(schema.pages).where(eq(schema.pages.id, childPage.id)).all();
      const survived = !deleted.includes(childPage.id) && childAfter?.deletedAt === null;
      return { fixed: survived, detail: survived ? "subpage survived & reparented" : `subpage deleted=${childAfter?.deletedAt}` };
    });

    // 15. H-09 (Trash): listTrashedIssues scoping
    await record("H-09a", "listTrashedIssues enforces membersSeeAllTasks=0", async () => {
      const t = await issues.createIssue(ws1.id, { title: "TrashSecret", project: hiddenProject.key }, owner);
      await issues.deleteIssue(ws1.id, t.issue.identifier, owner);
      const rows = await issues.listTrashedIssues(ws1.id, member.userId);
      const leaked = rows.some((r: any) => r.id === t.issue.id);
      return { fixed: !leaked, detail: leaked ? "hidden trashed task leaked" : "hidden trashed task filtered" };
    });

    // 16. H-09 (Export): private pages & personal automation rules excluded
    await record("H-09b", "Export excludes private pages & personal automations", async () => {
      const priv = await pagesLib.createPage(ws1.id, member.userId, { title: "PrivExport", doc: "secret" });
      db.insert(schema.automationRules)
        .values({ id: "pers-r1", workspaceId: ws1.id, ownerUserId: member.userId, name: "PersRule", enabled: 1, trigger: "{}", conditions: "[]", actions: "[]", createdBy: member.userId, updatedBy: member.userId, createdAt: now, updatedAt: now })
        .run();
      const outZip = path.join(root, "export.zip");
      await writeWorkspaceExport(ws1.id, outZip, { includeAttachments: false });
      const reader = await ZipReader.open(outZip);
      try {
        const entry = reader.list().find((e: any) => e.name === "workspace.json")!;
        const data = JSON.parse((await reader.read(entry, 8 * 1024 * 1024)).toString("utf8"));
        const leakedPage = data.pages.some((p: any) => p.id === priv.id);
        const leakedRule = data.automationRules.some((r: any) => r.name === "PersRule");
        return { fixed: !leakedPage && !leakedRule, detail: `leakedPage=${leakedPage}, leakedPersonalRule=${leakedRule}` };
      } finally {
        await reader.close();
      }
    });

    // 17. H-09 (personProfile & listCycles): hidden project cycle tasks excluded
    await record("H-09c", "personProfile & listCycles enforce membersSeeAllTasks=0", async () => {
      const { personProfile } = await importFrom<any>(target, "src/lib/org/team.ts");
      const { listCycles } = await importFrom<any>(target, "src/lib/planning/cycles.ts");
      const activeCycleId = "cycle-ab-1";
      db.insert(schema.cycles)
        .values({ id: activeCycleId, workspaceId: ws1.id, number: 1, name: "C1", startsAt: now, endsAt: new Date(Date.now() + 7 * 86400_000).toISOString(), status: "active", createdAt: now })
        .run();
      await db.update(schema.issues).set({ cycleId: activeCycleId }).where(eq(schema.issues.id, secretTask.issue.id));
      await db.update(schema.issues).set({ cycleId: activeCycleId }).where(eq(schema.issues.id, openTask.issue.id));
      const prof = personProfile(ws1.id, owner.userId, new Date(), member.userId);
      const cycles = await listCycles(ws1.id, member.userId);
      const cycleTotal = cycles[0]?.progress?.total ?? -1;
      const fixed = prof.cycleTasks === 0 && cycleTotal === 1;
      return { fixed, detail: `cycleTasks=${prof.cycleTasks}, cycleTotal=${cycleTotal} (expected 0, 1)` };
    });

    // 18. H-20: SSRF metadata URL blocking
    await record("H-20", "Model endpoint SSRF blocks 169.254.169.254", async () => {
      const mod = await importFrom<any>(target, "src/lib/model-endpoint.ts");
      if (typeof mod.assertSafeEndpointUrl !== "function") {
        return { fixed: false, detail: "no assertSafeEndpointUrl helper" };
      }
      try {
        await mod.assertSafeEndpointUrl("http://169.254.169.254/latest/meta-data/");
        return { fixed: false, detail: "metadata URL allowed" };
      } catch (err) {
        return { fixed: true, detail: `blocked: ${err instanceof Error ? err.message : String(err)}` };
      }
    });

    // 19. H-24: publicHealth integrity sanitization
    await record("H-24", "publicHealth() sanitizes integrity field", async () => {
      const src = readIfExists(target, "src/lib/ops/health.ts");
      const sanitized = src.includes('integrityOk ? "ok" : "error"');
      const h = await publicHealth();
      return { fixed: sanitized, detail: `sanitized=${sanitized}, current=${JSON.stringify((h as any).database?.integrity)}` };
    });

    // 20. H-25: Inbox displays approval request.params
    await record("H-25", "Inbox renders approval request.params", async () => {
      const src = readIfExists(target, "src/components/notifications-view.tsx");
      const ok = src.includes("JSON.stringify(request.params, null, 2)");
      return { fixed: ok, detail: ok ? "params rendered in <pre>" : "blind approval (params hidden)" };
    });

    // 21. H-27: useDocCollab no localStorage token leak
    await record("H-27", "useDocCollab does not store token in localStorage", async () => {
      const src = readIfExists(target, "src/components/use-doc-collab.ts");
      const leaks = src.includes("localStorage.setItem");
      return { fixed: !leaks, detail: leaks ? "writes session.token to localStorage" : "token kept in memory only" };
    });

    // 22. H-30: Electron will-navigate default-deny
    await record("H-30", "Electron will-navigate default-deny", async () => {
      const src = readIfExists(target, "electron/main.js");
      const autoOpen = /will-navigate[\s\S]{0,400}shell\.openExternal/.test(src);
      return { fixed: !autoOpen, detail: autoOpen ? "will-navigate calls shell.openExternal" : "default-deny on cross-origin" };
    });

    // Ensure openTask isn't unused warning
    void secretTask;
    void openTask;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return results;
}

function runSubprocess(target: string): ProbeResult[] {
  const tsxCli = path.join(TREATMENT_DIR, "node_modules", "tsx", "dist", "cli.mjs");
  const script = path.join(TREATMENT_DIR, "scripts/audit-verify/ab-lib-and-routes.ts");
  const proc = spawnSync(process.execPath, [tsxCli, script, "--target", target, "--worker"], {
    cwd: target,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (proc.status !== 0) {
    throw new Error(`Worker failed for ${target}:\n${proc.stderr}\n${proc.stdout}`);
  }
  const marker = "__AB_JSON__:";
  const line = proc.stdout.split("\n").find((l) => l.startsWith(marker));
  if (!line) throw new Error(`Missing JSON output for ${target}:\n${proc.stdout}`);
  return JSON.parse(line.slice(marker.length)) as ProbeResult[];
}

async function main() {
  const args = process.argv.slice(2);
  const targetIdx = args.indexOf("--target");
  if (args.includes("--worker") && targetIdx >= 0) {
    const res = await runWorker(args[targetIdx + 1]);
    console.log(`__AB_JSON__:${JSON.stringify(res)}`);
    return;
  }

  console.log("Running Control (v3.1.4 release-wt)...");
  const control = runSubprocess(CONTROL_DIR);
  console.log("Running Treatment (fix/security-audit-3.1.4)...");
  const treatment = runSubprocess(TREATMENT_DIR);

  const byIdC = new Map(control.map((r) => [r.id, r]));
  const byIdT = new Map(treatment.map((r) => [r.id, r]));
  const ids = [...new Set([...control.map((r) => r.id), ...treatment.map((r) => r.id)])];

  console.log("\n| ID | Scenario | Control (v3.1.4) | Treatment (fix) |");
  console.log("| --- | --- | --- | --- |");
  for (const id of ids) {
    const c = byIdC.get(id);
    const t = byIdT.get(id);
    const title = t?.title ?? c?.title ?? id;
    console.log(`| ${id} | ${title} | **${c?.status ?? "N/A"}** — ${c?.detail ?? ""} | **${t?.status ?? "N/A"}** — ${t?.detail ?? ""} |`);
  }

  const cVuln = control.filter((r) => r.status === "VULNERABLE").length;
  const cFixed = control.filter((r) => r.status === "FIXED").length;
  const tFixed = treatment.filter((r) => r.status === "FIXED").length;
  const tVuln = treatment.filter((r) => r.status === "VULNERABLE").length;
  const tErr = treatment.filter((r) => r.status === "ERROR").length;
  console.log(`\nSummary: Control ${cVuln} VULNERABLE / ${cFixed} FIXED | Treatment ${tFixed} FIXED / ${tVuln} VULNERABLE / ${tErr} ERROR`);

  const outPath = "/Users/lyq/.gemini/antigravity/brain/e8f0f43f-d0f7-46a8-94c4-c67ea38d1289/scratch/ab-lib-results.json";
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify({ control, treatment }, null, 2));
  if (tVuln > 0 || tErr > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
