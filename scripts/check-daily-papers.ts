import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paperArticleUrl, paperDocumentId, parseDailyPapers, parsePaperPaste, splitPaperLanguages, validDate } from "../src/lib/daily-papers";

async function main() {
  const data = mkdtempSync(join(tmpdir(), "tacos-daily-papers-check-"));
  process.env.TACOS_DATA_DIR = data;
  process.env.TACOS_SEED_DEMO = "0";
  const { getDb } = await import("../src/db/client");
  const db = getDb().$client;
  try {
    const { addDailyPaper, dailyPaperLinkRef, listDailyPapers, paperDay, setDailyPaperArchive } = await import("../src/lib/daily-paper-store");
    const { createApiKey } = await import("../src/lib/issues");
    const { GET, POST } = await import("../src/app/api/v1/daily-papers/route");
    const now = new Date().toISOString();
    for (const id of ["reader", "other"]) db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, id, "fixture", now);
    for (const id of ["papers", "elsewhere"]) {
      db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run(id, id, id.toUpperCase(), "reader", now);
      for (const user of ["reader", "other"]) db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run(id, user, "admin", now);
      // Daily Papers is a personal plugin; both readers install it (design-final p24).
      for (const user of ["reader", "other"]) db.prepare("INSERT INTO user_plugins(workspace_id,user_id,plugin,installed_at) VALUES(?,?,?,?)").run(id, user, "daily-papers", now);
    }
    const owner = { workspaceId: "papers", userId: "reader" };
    const paper = { date: paperDay(), title: "Synthetic paper", body: "## Abstract\nEnglish ecology paper notes.\n\n## Chinese version\n中文摘要。", source: "journal", doi: "https://doi.org/10.1234/Synthetic" };
    assert(validDate("2024-02-29"));
    assert(!validDate("2025-02-29"));
    assert(!validDate("2026-12-03T00:00:00Z"));
    const parsed = parseDailyPapers("# 2026-12-01 | Ecology\n**Paper title**\n## Abstract\nSummary.\n```md\n# 2026-11-30\n```\n# 2026-12-02 | New\nNew notes.");
    assert.deepEqual(parsed.entries.map(p => p.date), ["2026-12-02", "2026-12-01"]);
    assert.equal(parsed.entries[1].title, "Paper title");
    assert(parsePaperPaste("# 2099-01-01 | Future\nNotes", paperDay()).error);
    assert(parsePaperPaste("# 2026-12-01 | One\nNotes\n# 2026-12-02 | Two\nNotes", paperDay()).error);
    assert.equal(splitPaperLanguages(paper.body).chinese?.body, "中文摘要。");
    assert.equal(paperArticleUrl("10.1234/synthetic", ""), "https://doi.org/10.1234/synthetic");
    assert.equal(paperArticleUrl(null, "Source: javascript:alert(1)"), null);
    const document = "12345678-1234-1234-1234-123456789abc";
    assert.equal(paperDocumentId(`/papers/docs/${document}`, "papers"), document);
    assert.equal(paperDocumentId(`/elsewhere/docs/${document}`, "papers"), null);
    assert.equal(addDailyPaper(owner, paper).created, true);
    assert.equal(addDailyPaper(owner, { ...paper, title: "Overwrite attempt" }).created, false);
    assert.equal(listDailyPapers(owner)[0].title, paper.title);
    assert.equal(listDailyPapers(owner)[0].doi, "10.1234/synthetic");
    assert.equal(addDailyPaper(owner, { ...paper, date: paperDay(-1) }).created, false);
    assert.equal(listDailyPapers({ ...owner, userId: "other" }).length, 0);
    assert.equal(listDailyPapers({ ...owner, workspaceId: "elsewhere" }).length, 0);
    assert.equal(dailyPaperLinkRef(owner, paper.date).length, 43);
    assert.notEqual(dailyPaperLinkRef(owner, paper.date), dailyPaperLinkRef({ ...owner, userId: "other" }, paper.date));
    assert.equal(setDailyPaperArchive({ ...owner, userId: "other" }, paper.date, true), false);
    assert.equal(setDailyPaperArchive(owner, paper.date, true), true);
    assert(listDailyPapers(owner)[0].archivedAt);
    assert.equal(setDailyPaperArchive(owner, paper.date, false), true);
    assert.throws(() => setDailyPaperArchive(owner, paperDay(-7), false));
    assert.throws(() => addDailyPaper(owner, { ...paper, date: "2099-01-01" }));
    const full = await createApiKey("papers", "fixture-writer", ["read", "write"], null, 90, "reader");
    const read = await createApiKey("papers", "fixture-reader", ["read"], null, 90, "reader");
    const other = await createApiKey("papers", "fixture-other", ["read", "write"], null, 90, "other");
    db.prepare("INSERT INTO projects(id,workspace_id,name,key,created_by,created_at) VALUES(?,?,?,?,?,?)").run("fixture-project", "papers", "Fixture", "FIX", "reader", now);
    const restricted = await createApiKey("papers", "fixture-restricted", ["read", "write"], ["fixture-project"], 90, "reader");
    const request = (key: string | null, method = "GET", body?: unknown) => new Request("http://tacos.test/api/v1/daily-papers", {
      method, headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal((await GET(request(null))).status, 401);
    assert.equal((await GET(request(restricted.key))).status, 403);
    assert.equal((await POST(request(read.key, "POST", paper))).status, 403);
    assert.deepEqual(await (await GET(request(other.key))).json(), []);
    const metadata = await (await GET(request(full.key))).json();
    assert.equal(metadata.length, 1);
    assert.equal(metadata[0].body, undefined);
    assert.equal((await POST(request(full.key, "POST", { ...paper, date: paperDay(-1), doi: "10.1234/api" }))).status, 201);
    assert.equal((await POST(request(full.key, "POST", { ...paper, date: paperDay(-1), doi: "10.1234/api" }))).status, 200);
    assert(db.prepare("SELECT 1 FROM daily_paper_events WHERE actor='api:fixture-writer' AND via='api'").get());
    assert.equal((await POST(request(full.key, "POST", { ...paper, date: "invalid" }))).status, 400);
    console.log("PASS Daily Papers: parsing, language splitting, duplicate protection, private links, archive ownership, API scope, attribution and isolated SQLite persistence.");
  } finally {
    db.close();
    rmSync(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
