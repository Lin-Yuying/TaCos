/**
 * Live end-to-end HTTP controlled A/B experiment (`端到端对照实验`).
 * Starts real Next.js production servers for BOTH:
 *   - Control   (v3.1.4 untouched): /Volumes/Storage/tacos-shots/impl-agent-org/release-wt on :3414
 *   - Treatment (fixed branch):     /Volumes/Storage/TaCos-audit-fix on :3415
 *
 * Cleans up temp data dirs and stops both servers in finally.
 * NOTE: Caller removes temporary release-wt/.next afterwards so baseline stays clean.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const CONTROL_DIR = "/Volumes/Storage/tacos-shots/impl-agent-org/release-wt";
const TREATMENT_DIR = "/Volumes/Storage/TaCos-audit-fix";
const CONTROL_PORT = 44140;
const TREATMENT_PORT = 44240;

type LiveResult = {
  id: string;
  title: string;
  control: { status: "VULNERABLE" | "FIXED" | "INFO" | "ERROR"; detail: string };
  treatment: { status: "VULNERABLE" | "FIXED" | "INFO" | "ERROR"; detail: string };
};

type Fixture = {
  wsId: string;
  wsJoinCode: string;
  hiddenProjectId: string;
  openProjectId: string;
  secretTaskId: string;
  secretTaskIdentifier: string;
  openTaskId: string;
  ownerCookie: string;
  memberCookie: string;
  outsiderCookie: string;
  agentUsername: string;
  ownerApiKey: string;
  memberApiKey: string;
  ownerId: string;
  memberId: string;
  outsiderId: string;
};

function hashPasswordNode(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function waitForHealth(baseUrl: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.status < 500) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

function startServer(label: string, dir: string, port: number, dataDir: string): ChildProcess {
  const nextCli = path.join(dir, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [nextCli, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: dir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      TACOS_DATA_DIR: dataDir,
      TACOS_SEED_DEMO: "0",
      TACOS_SERVER_MODE: "1",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (d) => process.stdout.write(`[${label}:out] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[${label}:err] ${d}`));
  return child;
}

function seedFixture(dir: string, dataDir: string): Fixture {
  const require = createRequire(path.join(dir, "package.json"));
  const Database = require("better-sqlite3");
  const dbPath = path.join(dataDir, "tacos.db");
  const db = new Database(dbPath);
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 86_400_000).toISOString();

  const ownerId = "u-owner";
  const memberId = "u-member";
  const outsiderId = "u-outsider";
  const agentId = "u-agent";
  const agentUsername = "agent.testbot";
  const wsId = "ws-primary";
  const wsJoinCode = "JOINSECRET1234";
  const hiddenProjectId = "proj-hidden";
  const openProjectId = "proj-open";
  const secretTaskId = "task-secret";
  const openTaskId = "task-open";

  const pwHash = hashPasswordNode("Str0ng-E2E-Pass!");
  const insertUser = db.prepare(
    `INSERT INTO users (id, username, display_name, password_hash, role, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  insertUser.run(ownerId, "owner", "Owner User", pwHash, "admin", "person", now);
  insertUser.run(memberId, "member", "Member User", pwHash, "member", "person", now);
  insertUser.run(outsiderId, "outsider", "Outsider User", pwHash, "member", "person", now);
  insertUser.run(agentId, agentUsername, "Test Bot", pwHash, "member", "agent", now);

  const ownerSess = "sess-owner-token-e2e";
  const memberSess = "sess-member-token-e2e";
  const outsiderSess = "sess-outsider-token-e2e";
  const insertSess = db.prepare(`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`);
  insertSess.run(ownerSess, ownerId, expires, now);
  insertSess.run(memberSess, memberId, expires, now);
  insertSess.run(outsiderSess, outsiderId, expires, now);

  db.prepare(
    `INSERT INTO workspaces (id, name, key, created_by, members_see_all_tasks, created_at) VALUES (?, ?, ?, ?, 0, ?)`
  ).run(wsId, "Primary WS", "PRI", ownerId, now);
  db.prepare(
    `INSERT INTO join_codes (id, workspace_id, code, created_by, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run("jc-primary", wsId, wsJoinCode, ownerId, now);

  const insertMember = db.prepare(`INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`);
  insertMember.run(wsId, ownerId, "admin", now);
  insertMember.run(wsId, memberId, "member", now);

  // Outsider owns a separate workspace (for H-02 & throwaway ops test)
  db.prepare(
    `INSERT INTO workspaces (id, name, key, created_by, members_see_all_tasks, created_at) VALUES (?, ?, ?, ?, 1, ?)`
  ).run("ws-other", "Other WS", "OTH", outsiderId, now);
  db.prepare(
    `INSERT INTO join_codes (id, workspace_id, code, created_by, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run("jc-other", "ws-other", "OTHERJOIN999", outsiderId, now);
  insertMember.run("ws-other", outsiderId, "admin", now);

  const insertProject = db.prepare(
    `INSERT INTO projects (id, workspace_id, name, key, description, created_by, created_at) VALUES (?, ?, ?, ?, '', ?, ?)`
  );
  insertProject.run(hiddenProjectId, wsId, "Secret Project", "SEC", ownerId, now);
  insertProject.run(openProjectId, wsId, "Open Project", "OPN", ownerId, now);
  db.prepare(`INSERT INTO project_members (project_id, user_id, created_at) VALUES (?, ?, ?)`).run(openProjectId, memberId, now);

  const insertIssue = db.prepare(
    `INSERT INTO issues (id, workspace_id, project_id, number, identifier, title, description, status, priority, created_by, published_by, review_status, created_at, updated_at, position)
     VALUES (?, ?, ?, ?, ?, ?, '', 'todo', 1, ?, ?, 'approved', ?, ?, ?)`
  );
  insertIssue.run(secretTaskId, wsId, hiddenProjectId, 1, "SEC-1", "ULTRA_SECRET_TASK_TITLE", ownerId, ownerId, now, now, 1);
  insertIssue.run(openTaskId, wsId, openProjectId, 1, "OPN-1", "PUBLIC_VISIBLE_TASK", ownerId, ownerId, now, now, 2);

  // Seed private page owned by owner & hidden-project shared page for H-09-Pages
  db.prepare(
    `INSERT INTO pages (id, workspace_id, project_id, title, doc, shared, share_level, created_by, created_at, updated_at, position)
     VALUES (?, ?, NULL, ?, 'secret body', 0, 'view', ?, ?, ?, 1)`
  ).run("page-owner-priv", wsId, "OWNER_PRIVATE_DOC_TITLE", ownerId, now, now);
  db.prepare(
    `INSERT INTO pages (id, workspace_id, project_id, title, doc, shared, share_level, created_by, created_at, updated_at, position)
     VALUES (?, ?, ?, ?, 'hidden project body', 1, 'view', ?, ?, ?, 2)`
  ).run("page-hidden-proj", wsId, hiddenProjectId, "HIDDEN_PROJECT_DOC_TITLE", ownerId, now, now);

  // Seed sensitive AI proxy setting for H-03 RSC leak check
  db.prepare(
    `INSERT INTO ai_settings (workspace_id, base_url, model, api_key, proxy, updated_at) VALUES (?, '', '', '', ?, ?)`
  ).run(wsId, "http://secret-proxy-internal.local:8888", now);

  // API keys
  const ownerApiKey = `tacos_owner_${crypto.randomBytes(12).toString("hex")}`;
  const memberApiKey = `tacos_member_${crypto.randomBytes(12).toString("hex")}`;
  const insertKey = db.prepare(
    `INSERT INTO api_keys (id, workspace_id, name, key_hash, scopes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  insertKey.run("key-owner", wsId, "SECRET_OWNER_API_KEY_NAME", sha256(ownerApiKey), '["read","write"]', ownerId, now);
  insertKey.run("key-member", wsId, "MEMBER_KEY_NAME", sha256(memberApiKey), '["read"]', memberId, now);

  db.close();
  return {
    wsId,
    wsJoinCode,
    hiddenProjectId,
    openProjectId,
    secretTaskId,
    secretTaskIdentifier: "SEC-1",
    openTaskId,
    ownerCookie: `tacos_session=${ownerSess}`,
    memberCookie: `tacos_session=${memberSess}`,
    outsiderCookie: `tacos_session=${outsiderSess}`,
    agentUsername,
    ownerApiKey,
    memberApiKey,
    ownerId,
    memberId,
    outsiderId,
  };
}

async function runSuiteAgainst(label: string, baseUrl: string, f: Fixture): Promise<Record<string, { status: "VULNERABLE" | "FIXED" | "INFO" | "ERROR"; detail: string }>> {
  const out: Record<string, { status: "VULNERABLE" | "FIXED" | "INFO" | "ERROR"; detail: string }> = {};

  // 1. H-02: Non-member SSR request to /{wsId} (Next.js 16 PPR may stream redirect/error inside HTTP 200)
  try {
    const res = await fetch(`${baseUrl}/${f.wsId}`, {
      headers: { Cookie: f.outsiderCookie, Accept: "text/html" },
      redirect: "manual",
    });
    const body = await res.text();
    const loc = res.headers.get("location") ?? "";
    const leaked = body.includes("ULTRA_SECRET_TASK_TITLE") || body.includes("PUBLIC_VISIBLE_TASK");
    const streamedBlock =
      body.includes("NEXT_REDIRECT") ||
      body.includes("NEXT_HTTP_ERROR_FALLBACK") ||
      body.includes("__next_error__") ||
      body.includes("NEXT_HTTP_ERROR");
    const isRedirect = res.status >= 300 && res.status < 400;
    const isDenied = res.status === 403 || res.status === 404 || isRedirect || streamedBlock;
    out["H-02"] = {
      status: !leaked && isDenied ? "FIXED" : "VULNERABLE",
      detail: `HTTP ${res.status}${loc ? ` -> ${loc}` : ""}, streamedBlock=${streamedBlock}, leaked=${leaked}`,
    };
  } catch (err) {
    out["H-02"] = { status: "ERROR", detail: String(err) };
  }

  // 2. H-03: Plain member RSC leak on /{wsId}/settings
  try {
    const res = await fetch(`${baseUrl}/${f.wsId}/settings`, {
      headers: { Cookie: f.memberCookie },
      redirect: "follow",
    });
    const body = await res.text();
    const leaks: string[] = [];
    if (body.includes(f.wsJoinCode)) leaks.push("joinCode");
    if (body.includes("SECRET_OWNER_API_KEY_NAME")) leaks.push("ownerApiKey");
    if (body.includes("secret-proxy-internal.local")) leaks.push("ai.proxy");
    if (body.includes("mcp/server.ts")) leaks.push("mcpServerPath");
    out["H-03"] = {
      status: leaks.length === 0 ? "FIXED" : "VULNERABLE",
      detail: leaks.length === 0 ? `HTTP ${res.status}, 0 secrets leaked in RSC` : `leaked: ${leaks.join(", ")}`,
    };
  } catch (err) {
    out["H-03"] = { status: "ERROR", detail: String(err) };
  }

  // 3. H-09: membersSeeAllTasks=0 REST API & Search
  try {
    const apiRes = await fetch(`${baseUrl}/api/v1/issues`, {
      headers: { Authorization: `Bearer ${f.memberApiKey}` },
    });
    const apiBody = await apiRes.text();
    const searchRes = await fetch(`${baseUrl}/api/internal/${f.wsId}/search?q=ULTRA_SECRET`, {
      headers: { Cookie: f.memberCookie },
    });
    const searchBody = await searchRes.text();
    const personRes = await fetch(`${baseUrl}/${f.wsId}/people/${f.ownerId}`, {
      headers: { Cookie: f.memberCookie },
    });
    const personBody = await personRes.text();
    const leakedApi = apiBody.includes("ULTRA_SECRET_TASK_TITLE");
    const leakedSearch = searchBody.includes("ULTRA_SECRET_TASK_TITLE");
    const leakedPerson = personBody.includes("ULTRA_SECRET_TASK_TITLE");
    const anyLeak = leakedApi || leakedSearch || leakedPerson;
    out["H-09"] = {
      status: !anyLeak ? "FIXED" : "VULNERABLE",
      detail: `apiLeak=${leakedApi} (HTTP ${apiRes.status}), searchLeak=${leakedSearch} (HTTP ${searchRes.status}), personLeak=${leakedPerson}`,
    };
  } catch (err) {
    out["H-09"] = { status: "ERROR", detail: String(err) };
  }

  // 3b. H-09-Pages: GET /api/v1/pages as member (private & hidden-project docs must not leak)
  try {
    const pagesRes = await fetch(`${baseUrl}/api/v1/pages`, {
      headers: { Authorization: `Bearer ${f.memberApiKey}` },
    });
    const pagesBody = await pagesRes.text();
    const leakPriv = pagesBody.includes("OWNER_PRIVATE_DOC_TITLE");
    const leakHiddenProj = pagesBody.includes("HIDDEN_PROJECT_DOC_TITLE");
    out["H-09-Pages"] = {
      status: !leakPriv && !leakHiddenProj ? "FIXED" : "VULNERABLE",
      detail: `HTTP ${pagesRes.status}, leakPriv=${leakPriv}, leakHiddenProj=${leakHiddenProj}`,
    };
  } catch (err) {
    out["H-09-Pages"] = { status: "ERROR", detail: String(err) };
  }

  // 3c. H-06-Diag: Throwaway workspace owner (non-site-admin) calling ops diagnostics
  try {
    const diagRes = await fetch(`${baseUrl}/api/internal/ws-other/ops/diagnostics`, {
      headers: { Cookie: f.outsiderCookie },
    });
    const denied = diagRes.status === 401 || diagRes.status === 403;
    out["H-06-Diag"] = {
      status: denied ? "FIXED" : "VULNERABLE",
      detail: `HTTP ${diagRes.status}`,
    };
  } catch (err) {
    out["H-06-Diag"] = { status: "ERROR", detail: String(err) };
  }

  // 4. Activity & Review auth redirects (Next.js 16 PPR may stream NEXT_REDIRECT inside HTTP 200)
  try {
    const actRes = await fetch(`${baseUrl}/${f.wsId}/activity`, { headers: { Accept: "text/html" }, redirect: "manual" });
    const revRes = await fetch(`${baseUrl}/${f.wsId}/review`, { headers: { Accept: "text/html" }, redirect: "manual" });
    const actBody = await actRes.text();
    const revBody = await revRes.text();
    const actLoc = actRes.headers.get("location") ?? (actBody.match(/NEXT_REDIRECT;[^;]*;([^;"]+);/)?.[1] ?? "");
    const revLoc = revRes.headers.get("location") ?? (revBody.match(/NEXT_REDIRECT;[^;]*;([^;"]+);/)?.[1] ?? "");
    const actLogin = actLoc.startsWith("/login");
    const revLogin = revLoc.startsWith("/login");
    const ok = actLogin && revLogin;
    out["M-Redirect"] = {
      status: ok ? "FIXED" : "VULNERABLE",
      detail: `activity->${actLoc || `HTTP ${actRes.status}`}, review->${revLoc || `HTTP ${revRes.status}`}`,
    };
  } catch (err) {
    out["M-Redirect"] = { status: "ERROR", detail: String(err) };
  }

  // 5. MCP invalid null batch / oversized handling
  try {
    const res = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${f.memberApiKey}`,
      },
      body: JSON.stringify([null, { jsonrpc: "2.0", id: 1, method: "ping" }]),
    });
    const body = await res.text();
    const crashed = res.status >= 500;
    out["M-MCP"] = {
      status: !crashed ? "FIXED" : "VULNERABLE",
      detail: `HTTP ${res.status} (${body.slice(0, 80).replace(/\s+/g, " ")})`,
    };
  } catch (err) {
    out["M-MCP"] = { status: "ERROR", detail: String(err) };
  }

  // 6. Health endpoint sanitization
  try {
    const res = await fetch(`${baseUrl}/api/health`);
    const text = await res.text();
    const hasPath = text.includes("/tmp/") || text.includes("/var/folders/") || text.includes("tacos.db");
    out["L-Health"] = {
      status: !hasPath && (res.status === 200 || res.status === 503) ? "FIXED" : "VULNERABLE",
      detail: `HTTP ${res.status}, leakedPath=${hasPath}`,
    };
  } catch (err) {
    out["L-Health"] = { status: "ERROR", detail: String(err) };
  }

  // 7. Happy-path Smoke (owner sees secret task, member sees open task)
  try {
    const ownerRes = await fetch(`${baseUrl}/api/v1/issues`, {
      headers: { Authorization: `Bearer ${f.ownerApiKey}` },
    });
    const ownerBody = await ownerRes.text();
    const memberRes = await fetch(`${baseUrl}/api/v1/issues`, {
      headers: { Authorization: `Bearer ${f.memberApiKey}` },
    });
    const memberBody = await memberRes.text();
    const ok = ownerRes.status === 200 && ownerBody.includes("ULTRA_SECRET_TASK_TITLE") && memberRes.status === 200 && memberBody.includes("PUBLIC_VISIBLE_TASK");
    out["Smoke"] = {
      status: ok ? "FIXED" : "ERROR",
      detail: `${label}: ownerHTTP=${ownerRes.status}, memberHTTP=${memberRes.status}, ok=${ok}`,
    };
  } catch (err) {
    out["Smoke"] = { status: "ERROR", detail: String(err) };
  }

  return out;
}

async function main() {
  // Build Control (release-wt) cleanly — NEVER edit any source files there.
  // Turbopack font fetch checks uppercase HTTP_PROXY/HTTPS_PROXY and fails on socks5 all_proxy.
  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HTTP_PROXY: process.env.HTTP_PROXY || process.env.http_proxy || "",
    HTTPS_PROXY: process.env.HTTPS_PROXY || process.env.https_proxy || "",
    NO_PROXY: process.env.NO_PROXY || process.env.no_proxy || "localhost,127.0.0.1,::1",
  };
  delete buildEnv.all_proxy;
  delete buildEnv.ALL_PROXY;
  if (!fs.existsSync(path.join(CONTROL_DIR, ".next", "BUILD_ID"))) {
    console.log("Building Control (release-wt v3.1.4)...");
    let build = spawnSync("npm", ["run", "build"], {
      cwd: CONTROL_DIR,
      env: buildEnv,
      stdio: "inherit",
    });
    if (build.status !== 0) {
      console.log("Retrying Control (release-wt v3.1.4) build once...");
      build = spawnSync("npm", ["run", "build"], {
        cwd: CONTROL_DIR,
        env: buildEnv,
        stdio: "inherit",
      });
    }
    if (build.status !== 0) {
      throw new Error("Control (release-wt) build failed");
    }
  } else {
    console.log("Reusing existing Control (release-wt v3.1.4) .next build.");
  }

  const cData = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-live-control-"));
  const tData = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-live-treat-"));
  let cProc: ChildProcess | null = null;
  let tProc: ChildProcess | null = null;

  try {
    const cUrl = `http://127.0.0.1:${CONTROL_PORT}`;
    const tUrl = `http://127.0.0.1:${TREATMENT_PORT}`;
    cProc = startServer("control", CONTROL_DIR, CONTROL_PORT, cData);
    tProc = startServer("treatment", TREATMENT_DIR, TREATMENT_PORT, tData);

    // Wait for both servers to run DB migrations & listen
    await Promise.all([waitForHealth(cUrl), waitForHealth(tUrl)]);

    // Seed identical fixtures in both fresh DBs
    const cFix = seedFixture(CONTROL_DIR, cData);
    const tFix = seedFixture(TREATMENT_DIR, tData);

    console.log("Running live HTTP E2E probes against Control & Treatment...");
    const [cRes, tRes] = await Promise.all([
      runSuiteAgainst("Control", cUrl, cFix),
      runSuiteAgainst("Treatment", tUrl, tFix),
    ]);

    const titles: Record<string, string> = {
      "H-02": "Non-member SSR GET /{wsId}",
      "H-03": "Plain member RSC secret leak on /settings",
      "H-09": "membersSeeAllTasks=0 REST/Search/Person isolation",
      "H-09-Pages": "GET /api/v1/pages hides private & hidden-project docs",
      "H-06-Diag": "Throwaway owner blocked from ops diagnostics",
      "M-Redirect": "Unauthenticated /activity & /review redirect to /login",
      "M-MCP": "POST /api/mcp malformed null batch handling",
      "L-Health": "GET /api/health sanitized (no DB/path leak)",
      Smoke: "Normal owner & member workflow smoke test",
    };

    const rows: LiveResult[] = Object.keys(titles).map((id) => ({
      id,
      title: titles[id],
      control: cRes[id],
      treatment: tRes[id],
    }));

    console.log("\n| ID | Scenario | Control (v3.1.4) | Treatment (fix) |");
    console.log("| --- | --- | --- | --- |");
    for (const row of rows) {
      console.log(`| ${row.id} | ${row.title} | **${row.control.status}** — ${row.control.detail} | **${row.treatment.status}** — ${row.treatment.detail} |`);
    }

    const outPath = "/Users/lyq/.gemini/antigravity/brain/e8f0f43f-d0f7-46a8-94c4-c67ea38d1289/scratch/ab-live-results.json";
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify({ rows }, null, 2));

    const bad = rows.filter((r) => r.treatment.status === "VULNERABLE" || r.treatment.status === "ERROR");
    if (bad.length > 0) process.exitCode = 1;
  } finally {
    cProc?.kill("SIGTERM");
    tProc?.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 800));
    fs.rmSync(cData, { recursive: true, force: true });
    fs.rmSync(tData, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
