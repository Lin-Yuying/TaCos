import { createHash, randomUUID } from "node:crypto";
import { getDb } from "@/db/client";
import { TacosError } from "@/lib/issues";
import { validDate } from "./daily-papers";

const SOURCES = ["journal", "preprint", "manual"] as const;
type Source = (typeof SOURCES)[number];
export type SavedPaper = {
  date: string; title: string; body: string; doi: string | null; source: Source; archivedAt: string | null;
};
type Owner = { workspaceId: string; userId: string; actor?: string; via?: string };

export function paperDay(offset = 0) {
  return new Date(Date.now() + (8 + offset * 24) * 3_600_000).toISOString().slice(0, 10);
}
function scope(o: Owner) { return [o.workspaceId, o.userId] as const; }

function event(o: Owner, date: string, type: string) {
  getDb().$client.prepare(`INSERT INTO daily_paper_events(id,workspace_id,user_id,date,type,actor,via,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(randomUUID(), ...scope(o), date, type, o.actor ?? o.userId, o.via ?? "web", new Date().toISOString());
}

// Links identify one private workspace/user/date entry, never another user's paper on the same date.
export function dailyPaperLinkRef(o: Owner, date: string) {
  return createHash("sha256").update(JSON.stringify([o.workspaceId, o.userId, date])).digest("base64url");
}

export function listDailyPapers(o: Owner): SavedPaper[] {
  return getDb().$client.prepare(`SELECT date,title,body,doi,source,archived_at AS archivedAt FROM daily_papers
    WHERE workspace_id=? AND user_id=? ORDER BY date DESC`).all(...scope(o)) as SavedPaper[];
}

export function addDailyPaper(o: Owner, input: Record<string, unknown>) {
  const { date, title, body, source } = input;
  if (typeof date !== "string" || !validDate(date) || date > paperDay()) throw new TacosError("请选择有效日期", 400);
  if (typeof title !== "string" || !title.trim() || title.length > 600) throw new TacosError("论文标题无效", 400);
  if (typeof body !== "string" || !body.trim() || body.length > 60000) throw new TacosError("论文内容为空或太长", 400);
  if (typeof source !== "string" || !SOURCES.includes(source as Source)) throw new TacosError("论文来源无效", 400);
  if (input.doi != null && typeof input.doi !== "string") throw new TacosError("DOI 无效", 400);
  const doi = (input.doi as string | undefined)?.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "") || null;
  if (doi && (doi.length > 280 || !/^10\.\d{4,9}\/[^\s]+$/.test(doi))) throw new TacosError("DOI 无效", 400);
  const db = getDb().$client;
  return db.transaction(() => {
    const result = db.prepare(`INSERT INTO daily_papers(workspace_id,user_id,date,title,body,doi,source)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(...scope(o), date, title.trim(), body.trim(), doi, source);
    if (result.changes) event(o, date, "created");
    return { created: result.changes === 1 };
  })();
}

export function setDailyPaperArchive(o: Owner, date: string, archive: boolean) {
  if (!validDate(date) || (!archive && date < paperDay(-6))) throw new TacosError("这篇论文不在最近七天内", 400);
  const db = getDb().$client;
  return db.transaction(() => {
    const changed = db.prepare(`UPDATE daily_papers SET archived_at=? WHERE workspace_id=? AND user_id=? AND date=?`)
      .run(archive ? new Date().toISOString() : null, ...scope(o), date).changes === 1;
    if (changed) event(o, date, archive ? "archived" : "restored");
    return changed;
  })();
}
