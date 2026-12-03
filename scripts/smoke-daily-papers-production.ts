/** Run after npm run build. Starts a separate production server with synthetic data. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createServer } from "node:net";

async function main() {
  const root = resolve(process.argv[2] || ".");
  const data = mkdtempSync(join(tmpdir(), "tacos-papers-http-"));
  process.env.TACOS_DATA_DIR = data;
  process.env.TACOS_SEED_DEMO = "0";
  const { getDb } = await import("../src/db/client");
  const { addDailyPaper, dailyPaperLinkRef, paperDay } = await import("../src/lib/daily-paper-store");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const user of ["reader", "other"]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(user, user, user, "synthetic", now);
    db.prepare("INSERT INTO sessions(id,user_id,expires_at,created_at) VALUES(?,?,?,?)").run(`fixture-${user}`, user, new Date(Date.now() + 3600000).toISOString(), now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("papers", "Paper checks", "PAP", "reader", now);
  for (const user of ["reader", "other"]) db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("papers", user, "admin", now);
  const owner = { workspaceId: "papers", userId: "reader" };
  addDailyPaper(owner, { date: paperDay(), title: "Private synthetic paper", body: "## Abstract\nIsolated paper notes.\n## Chinese version\n隔离测试。", source: "manual" });
  addDailyPaper(owner, { date: paperDay(-8), title: "Archived synthetic paper", body: "Old synthetic notes.", source: "manual" });
  const ref = dailyPaperLinkRef(owner, paperDay());
  db.close();
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: root, env: { ...process.env, NODE_ENV: "production" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  server.stdout.on("data", chunk => { logs += String(chunk); });
  server.stderr.on("data", chunk => { logs += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      if (server.exitCode !== null) throw new Error(logs);
      try { if ((await fetch(base + "/login")).ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert(ready, logs);
    const page = async (path: string, user?: string) => {
      const response = await fetch(base + path, { headers: user ? { cookie: `tacos_session=fixture-${user}` } : {}, redirect: "manual" });
      return { status: response.status, text: await response.text() };
    };
    const guest = await page("/papers/daily-papers");
    assert(!guest.text.includes("Private synthetic paper"));
    const recent = await page("/papers/daily-papers", "reader");
    assert.equal(recent.status, 200, logs);
    assert(recent.text.includes("Private synthetic paper"));
    assert(!recent.text.includes("Archived synthetic paper"));
    assert(recent.text.includes('data-testid="nav-daily-papers"'));
    const archive = await page("/papers/daily-papers?archive=1", "reader");
    assert.equal(archive.status, 200);
    assert(archive.text.includes("Archived synthetic paper"));
    const other = await page("/papers/daily-papers?paper=" + ref, "other");
    assert.equal(other.status, 200);
    assert(other.text.includes("This paper is unavailable to your account."));
    assert(!other.text.includes("Private synthetic paper"));
    assert(!logs.includes("SQLITE_ERROR"), logs);
    console.log("PASS production HTTP: login, authenticated feed, archive, sidebar entry, guest isolation and private card links.");
  } finally {
    const stopped = new Promise<void>(resolve => server.once("exit", () => resolve()));
    server.kill("SIGTERM");
    await stopped;
    rmSync(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
