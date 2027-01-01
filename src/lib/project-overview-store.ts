import { randomUUID } from "node:crypto";
import { getDb } from "@/db/client";
import { recordActivity, type ActivityActor } from "@/lib/activity";
import { TacosError, createProject, getOverviewAccess, getProject, listProjects } from "@/lib/issues";
import { EMPTY_PROJECT_PROPERTIES, PROJECT_PHASES, PROJECT_URGENCIES, PROJECT_HEALTH, type ProjectHealth, type ProjectProperties, type ProjectUpdate, PROJECT_COVER_PRESETS, PROJECT_COVER_MAX_BYTES, type ProjectCover, type ProjectCoverPreset } from "./project-overview-details";

import { isParagraphSpacing, type OverviewSpacing, type ParagraphSpacing } from "./overview-paragraph-spacing";
import { sniffImage } from "./image-sniff";

const prepared = new WeakSet<ReturnType<typeof getDb>>();
function client() {
  const db = getDb();
  // Additive schema: a development reload can retain the SQLite handle.
  if (!prepared.has(db)) {
    db.$client.exec(`
      CREATE TABLE IF NOT EXISTS project_overview_properties (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        status TEXT, priority TEXT, target_date TEXT,
        mcp_auto_approve_issues INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS project_overview_updates (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        health TEXT NOT NULL, body TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_overview_covers (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        preset TEXT, content_type TEXT, image BLOB, version TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS project_overview_updates_project ON project_overview_updates(project_id, created_at DESC);
    `);
    const cols = db.$client.prepare("PRAGMA table_info(project_overview_properties)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "mcp_auto_approve_issues")) {
      db.$client.exec("ALTER TABLE project_overview_properties ADD COLUMN mcp_auto_approve_issues INTEGER NOT NULL DEFAULT 0");
    }
    prepared.add(db);
  }
  return db.$client;
}

export async function readProjectOverviewDetails(workspaceId: string, projectId: string, viewerId: string) {
  const access = await getOverviewAccess(workspaceId, projectId, viewerId);
  if (!access.canView)
    return { properties: EMPTY_PROJECT_PROPERTIES, latest: null, cover: null, spacing: {} };
  const project = await getProject(workspaceId, projectId, viewerId);
  if (!project) return { properties: EMPTY_PROJECT_PROPERTIES, latest: null, cover: null, spacing: {} };
  const db = client();
  const rawProps = db.prepare("SELECT status, priority, target_date AS targetDate, mcp_auto_approve_issues AS mcpAutoApprove FROM project_overview_properties WHERE project_id=?").get(project.id) as { status: ProjectProperties["status"]; priority: ProjectProperties["priority"]; targetDate: string | null; mcpAutoApprove: number | null } | undefined;
  const properties: ProjectProperties = rawProps
    ? {
        status: rawProps.status,
        priority: rawProps.priority,
        targetDate: rawProps.targetDate,
        ...(rawProps.mcpAutoApprove === 1 ? { mcpAutoApproveIssues: true } : {}),
      }
    : EMPTY_PROJECT_PROPERTIES;
  const cover = db.prepare("SELECT preset, version FROM project_overview_covers WHERE project_id=?").get(project.id) as ProjectCover | undefined;
  return { properties, latest: latestUpdate(project.id), cover: cover ?? null, spacing: overviewSpacing(project.id) };
}

function latestUpdate(projectId: string) {
  return (client().prepare(`SELECT upd.id, upd.health, upd.body, upd.created_at AS createdAt,
    upd.created_by AS authorId, u.display_name AS name, u.avatar
    FROM project_overview_updates upd LEFT JOIN users u ON u.id=upd.created_by
    WHERE upd.project_id=? ORDER BY upd.created_at DESC, upd.rowid DESC LIMIT 1`).get(projectId) as ProjectUpdate | undefined) ?? null;
}

export function countProjectOverviewUpdates(projectId: string): number {
  const row = client()
    .prepare("SELECT COUNT(*) AS n FROM project_overview_updates WHERE project_id=?")
    .get(projectId) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/** Trusted internal/stdio MCP read when no viewerId is present. */
export function listProjectOverviewUpdatesUnfiltered(projectId: string, limit = 20): ProjectUpdate[] {
  const capped = Math.min(200, Math.max(1, Math.trunc(limit)));
  return client().prepare(`SELECT upd.id, upd.health, upd.body, upd.created_at AS createdAt,
    upd.created_by AS authorId, u.display_name AS name, u.avatar
    FROM project_overview_updates upd LEFT JOIN users u ON u.id=upd.created_by
    WHERE upd.project_id=? ORDER BY upd.created_at DESC, upd.rowid DESC LIMIT ?`).all(projectId, capped) as ProjectUpdate[];
}

/** design-final p03/01 "All updates": every update of the project, newest first. */
export async function listProjectOverviewUpdates(workspaceId: string, projectId: string, viewerId: string): Promise<ProjectUpdate[]> {
  if (!(await getOverviewAccess(workspaceId, projectId, viewerId)).canView) throw new TacosError("Project not found", 404);
  const project = await getProject(workspaceId, projectId, viewerId);
  if (!project) throw new TacosError("Project not found", 404);
  return listProjectOverviewUpdatesUnfiltered(project.id, 200);
}

/** design-final p08/01: each project's status, target date and the health of its latest update. */
export async function projectDirectoryFacts(
  projectIds: string[],
  acl?: { workspaceId: string; viewerId: string }
): Promise<Map<string, { status: ProjectProperties["status"]; targetDate: string | null; health: ProjectHealth | null }>> {
  const out = new Map<string, { status: ProjectProperties["status"]; targetDate: string | null; health: ProjectHealth | null }>();
  if (!projectIds.length) return out;
  const db = client();
  for (const id of projectIds) out.set(id, { status: null, targetDate: null, health: null });
  for (let i = 0; i < projectIds.length; i += 500) {
    const chunk = projectIds.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(",");
    const props = db.prepare(`SELECT project_id AS id, status, target_date AS targetDate FROM project_overview_properties WHERE project_id IN (${marks})`)
      .all(...chunk) as { id: string; status: ProjectProperties["status"]; targetDate: string | null }[];
    const health = db.prepare(`SELECT project_id AS id, health FROM project_overview_updates u WHERE project_id IN (${marks})
      AND rowid = (SELECT rowid FROM project_overview_updates WHERE project_id = u.project_id ORDER BY created_at DESC, rowid DESC LIMIT 1)`)
      .all(...chunk) as { id: string; health: ProjectHealth }[];
    for (const row of props) out.set(row.id, { ...out.get(row.id)!, status: row.status, targetDate: row.targetDate });
    for (const row of health) out.set(row.id, { ...out.get(row.id)!, health: row.health });
  }
  if (acl) {
    await Promise.all(
      projectIds.map(async (id) => {
        if (!(await getOverviewAccess(acl.workspaceId, id, acl.viewerId)).canView) {
          out.set(id, { status: null, targetDate: null, health: null });
        }
      })
    );
  }
  return out;
}

function validateUpdate(health: ProjectHealth, text: string) {
  if (!Object.hasOwn(PROJECT_HEALTH, health) || typeof text !== "string" || !text.trim() || text.length > 12000)
    throw new TacosError("Enter a project update of 1 to 12,000 characters.");
}

async function requireEditor(workspaceId: string, projectId: string, userId: string) {
  if (!(await getOverviewAccess(workspaceId, projectId, userId)).canEdit)
    throw new TacosError("You cannot edit this project overview", 403);
}

function overviewSpacing(projectId: string): OverviewSpacing {
  const db = client();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_overview_paragraph_spacing'").get()) return {};
  const rows = db.prepare("SELECT paragraph, settings FROM project_overview_paragraph_spacing WHERE project_id=?")
    .all(projectId) as { paragraph: string; settings: string }[];
  return Object.fromEntries(rows.flatMap(({ paragraph, settings }) => {
    try { const value: unknown = JSON.parse(settings); return isParagraphSpacing(value) ? [[paragraph, value]] : []; }
    catch { return []; }
  }));
}

export async function setOverviewSpacing(workspaceId: string, projectId: string, userId: string, keys: string[], value: ParagraphSpacing | null) {
  await requireEditor(workspaceId, projectId, userId);
  if (!Array.isArray(keys) || !keys.length || keys.length > 200 ||
      keys.some((key) => typeof key !== "string" || !/^[a-z0-9]{1,7}_[a-z0-9]{1,7}_[1-9][0-9]{0,5}$/.test(key)) ||
      value !== null && !isParagraphSpacing(value)) throw new TacosError("Invalid paragraph spacing");
  const db = client();
  db.exec(`
      CREATE TABLE IF NOT EXISTS project_overview_paragraph_spacing (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        paragraph TEXT NOT NULL, settings TEXT NOT NULL, PRIMARY KEY(project_id, paragraph)
      );
  `);
  const put = db.prepare(`INSERT INTO project_overview_paragraph_spacing (project_id, paragraph, settings) VALUES (?,?,?)
    ON CONFLICT(project_id, paragraph) DO UPDATE SET settings=excluded.settings`);
  const remove = db.prepare("DELETE FROM project_overview_paragraph_spacing WHERE project_id=? AND paragraph=?");
  db.transaction(() => {
    for (const key of new Set(keys)) {
      if (value === null) remove.run(projectId, key);
      else put.run(projectId, key, JSON.stringify(value));
    }
  })();
  return overviewSpacing(projectId);
}

export async function patchProjectOverview(workspaceId: string, projectId: string, userId: string, property: keyof ProjectProperties, value: string | null) {
  const access = await getOverviewAccess(workspaceId, projectId, userId);
  if (!access.canEdit) throw new TacosError("You cannot edit this project overview", 403);
  const column = { status: "status", priority: "priority", targetDate: "target_date", mcpAutoApproveIssues: "mcp_auto_approve_issues" }[property];
  if (!column || !["status", "priority", "target_date", "mcp_auto_approve_issues"].includes(column)) throw new TacosError("Invalid project property");
  if (property === "mcpAutoApproveIssues") {
    if (!access.manage) throw new TacosError("Only the project lead or a workspace admin can change agent auto-approve", 403);
    const flag = value === "1" || value === "true" ? 1 : 0;
    client().prepare(`INSERT INTO project_overview_properties (project_id, mcp_auto_approve_issues) VALUES (?,?)
      ON CONFLICT(project_id) DO UPDATE SET mcp_auto_approve_issues=excluded.mcp_auto_approve_issues`).run(projectId, flag);
    return flag ? "1" : "0";
  }
  if (property === "status") {
    const current = client().prepare("SELECT status FROM project_overview_properties WHERE project_id=?").get(projectId) as { status?: string | null } | undefined;
    if ((value === "paused" || current?.status === "paused") && !access.manage) {
      throw new TacosError("Only the project lead or a workspace admin can pause or resume project agents", 403);
    }
  }
  if (value !== null) {
    if (typeof value !== "string") throw new TacosError("Invalid project property");
    if (property === "status" && !Object.hasOwn(PROJECT_PHASES, value) ||
        property === "priority" && !Object.hasOwn(PROJECT_URGENCIES, value)) throw new TacosError("Invalid project property");
    if (property === "targetDate") {
      const date = new Date(value + "T00:00:00.000Z");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0,10) !== value)
        throw new TacosError("Target date must be a calendar date (YYYY-MM-DD)");
    }
  }
  client().prepare(`INSERT INTO project_overview_properties (project_id,${column}) VALUES (?,?)
    ON CONFLICT(project_id) DO UPDATE SET ${column}=excluded.${column}`).run(projectId, value);
  try {
    const db = client();
    const proj = db.prepare("SELECT name, created_by AS createdBy FROM projects WHERE id=?").get(projectId) as { name: string; createdBy: string | null } | undefined;
    const author = db.prepare("SELECT display_name AS name FROM users WHERE id=?").get(userId) as { name: string } | undefined;
    await recordActivity({
      workspaceId,
      objectType: "project",
      objectId: projectId,
      type: "project_property_changed",
      data: { title: proj?.name ?? "", property, to: value },
      actor: { kind: "user", userId, displayName: author?.name ?? "A member" },
      projectId,
      ownerId: proj?.createdBy ?? null,
      visibility: "project",
    });
  } catch {
    // Activity errors never block property updates.
  }
  return value;
}

export async function publishProjectOverviewUpdate(
  workspaceId: string,
  projectId: string,
  userId: string,
  health: ProjectHealth,
  text: string,
  actorOverride?: ActivityActor
) {
  await requireEditor(workspaceId, projectId, userId);
  validateUpdate(health, text);
  const db = client();
  const author = db.prepare("SELECT display_name AS name, avatar FROM users WHERE id=?").get(userId) as { name: string | null; avatar: string | null } | undefined;
  const update: ProjectUpdate = { id: randomUUID(), health, body: text.trim(), createdAt: new Date().toISOString(), authorId: userId, name: author?.name ?? null, avatar: author?.avatar ?? null };
  db.prepare("INSERT INTO project_overview_updates(id,project_id,health,body,created_by,created_at) VALUES(?,?,?,?,?,?)")
    .run(update.id, projectId, health, update.body, userId, update.createdAt);
  try {
    const proj = db.prepare("SELECT name, created_by AS createdBy FROM projects WHERE id=?").get(projectId) as { name: string; createdBy: string | null } | undefined;
    await recordActivity({
      workspaceId,
      objectType: "project",
      objectId: projectId,
      type: "project_update_posted",
      data: { title: proj?.name ?? "", health, preview: update.body.slice(0, 160) },
      actor: actorOverride ?? { kind: "user", userId, displayName: author?.name ?? "A member" },
      projectId,
      ownerId: proj?.createdBy ?? null,
      visibility: "project",
    });
  } catch {
    // Activity errors never block publishing updates.
  }
  return update;
}


export async function editProjectOverviewUpdate(workspaceId: string, projectId: string, userId: string, id: string, health: ProjectHealth, text: string) {
  await requireEditor(workspaceId, projectId, userId);
  validateUpdate(health, text);
  const result = client().prepare(`UPDATE project_overview_updates SET health=?, body=?
    WHERE project_id=? AND id=? AND created_by=?`).run(health, text.trim(), projectId, id, userId);
  if (!result.changes) throw new TacosError("Only the author can edit this update.", 403);
  return latestUpdate(projectId);
}

export async function deleteProjectOverviewUpdate(workspaceId: string, projectId: string, userId: string, id: string) {
  const access = await getOverviewAccess(workspaceId, projectId, userId);
  if (!access.canEdit) throw new TacosError("You cannot edit this project overview", 403);
  const result = client().prepare(`DELETE FROM project_overview_updates
    WHERE project_id=? AND id=? AND (created_by=? OR ?=1)`).run(projectId, id, userId, access.manage ? 1 : 0);
  if (!result.changes) throw new TacosError("You cannot delete this update.", 403);
  return latestUpdate(projectId);
}

// The directory displays only recorded changes. Project metadata activity is visible
// with the project; private Overview revisions and updates require Overview access.
export async function listProjectDirectoryDates(workspaceId: string, viewerId: string, visibleIds: ReadonlySet<string>) {
  const db = getDb().$client;
  const hasUpdates = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_overview_updates'").get());
  const rows = db.prepare(`SELECT p.id, p.created_at AS createdAt,
    (SELECT MAX(e.created_at) FROM events e WHERE e.workspace_id=p.workspace_id AND e.object_type='project'
      AND e.object_id=p.id AND e.type IN ('project_updated','project_renamed') AND e.visibility='project') AS metadataAt,
    (SELECT MAX(d.created_at) FROM overview_doc_edits d WHERE d.project_id=p.id) AS descriptionAt,
    ${hasUpdates ? "(SELECT MAX(u.created_at) FROM project_overview_updates u WHERE u.project_id=p.id)" : "NULL"} AS publishedAt
    FROM projects p WHERE p.workspace_id=? AND p.deleted_at IS NULL`).all(workspaceId) as {
    id: string; createdAt: string; metadataAt: string | null; descriptionAt: string | null; publishedAt: string | null;
  }[];
  const dates = await Promise.all(rows.filter(({ id }) => visibleIds.has(id)).map(async (row) => {
    const latestOverview = [row.descriptionAt, row.publishedAt].filter((value): value is string => value !== null).sort().at(-1);
    const updatedAt = latestOverview && latestOverview > (row.metadataAt ?? "") && (await getOverviewAccess(workspaceId, row.id, viewerId)).canView
      ? latestOverview : row.metadataAt;
    return [row.id, { createdAt: row.createdAt, updatedAt }] as const;
  }));
  return new Map(dates);
}

export async function saveOverviewCover(workspaceId: string, projectId: string, userId: string, form: FormData): Promise<ProjectCover | null> {
  const project = await getProject(workspaceId, projectId, userId);
  if (!project) throw new TacosError("Project not found", 404);
  await requireEditor(workspaceId, project.id, userId);
  const db = client();
  const mode = form.get("mode");
  if (mode === "remove") {
    db.prepare("DELETE FROM project_overview_covers WHERE project_id=?").run(project.id);
    return null;
  }
  let preset: ProjectCoverPreset | null = null;
  let contentType: string | null = null;
  let bytes: Buffer | null = null;
  if (mode === "preset") {
    const value = form.get("preset");
    if (typeof value !== "string" || !Object.hasOwn(PROJECT_COVER_PRESETS, value)) throw new TacosError("Unknown cover");
    preset = value as ProjectCoverPreset;
  } else if (mode === "upload") {
    const file = form.get("image");
    if (!(file instanceof File) || !file.size) throw new TacosError("A cover has to be an image");
    if (file.size > PROJECT_COVER_MAX_BYTES) throw new TacosError("Cover images must be 4 MB or smaller.");
    bytes = Buffer.from(await file.arrayBuffer());
    contentType = sniffImage(bytes.subarray(0, 12));
    if (!contentType) throw new TacosError("A cover has to be an image");
  } else {
    throw new TacosError("Unknown cover");
  }
  const version = randomUUID();
  db.prepare(`INSERT INTO project_overview_covers(project_id,preset,content_type,image,version) VALUES(?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET preset=excluded.preset,content_type=excluded.content_type,image=excluded.image,version=excluded.version`)
    .run(project.id, preset, contentType, bytes, version);
  return { preset, version };
}

export async function readOverviewCoverImage(workspaceId: string, projectId: string, userId: string) {
  const project = await getProject(workspaceId, projectId, userId);
  if (!project || !(await getOverviewAccess(workspaceId, project.id, userId)).canView) return null;
  const row = client().prepare("SELECT image, content_type AS contentType FROM project_overview_covers WHERE project_id=? AND image IS NOT NULL")
    .get(project.id) as { image: Buffer; contentType: string } | undefined;
  return row ?? null;
}

// A project setup is a reusable starting point, not a second copy of live work or ACLs.
export async function duplicateProjectSetup(workspaceId: string, projectId: string, viewerId: string) {
  const source = await getProject(workspaceId, projectId, viewerId);
  if (!source) throw new TacosError("Project not found", 404);
  await requireEditor(workspaceId, source.id, viewerId);
  const names = new Set((await listProjects(workspaceId, viewerId)).map(({ name }) => name.toLocaleLowerCase()));
  let sequence = 1;
  const candidate = () => {
    const suffix = sequence === 1 ? " (copy)" : ` (copy ${sequence})`;
    return source.name.slice(0, 50 - suffix.length).trimEnd() + suffix;
  };
  while (names.has(candidate().toLocaleLowerCase())) sequence++;
  const sqlite = client();
  return createProject({ workspaceId, name: candidate(), description: source.description, createdBy: viewerId }, {
    doc: source.doc, icon: source.icon, color: source.color,
    initialize(id) {
      sqlite.prepare(`INSERT INTO project_overview_properties(project_id,status,priority,target_date)
        SELECT ?,status,priority,target_date FROM project_overview_properties WHERE project_id=?`).run(id, source.id);
      sqlite.prepare(`INSERT INTO project_overview_covers(project_id,preset,content_type,image,version)
        SELECT ?,preset,content_type,image,? FROM project_overview_covers WHERE project_id=?`).run(id, randomUUID(), source.id);
    },
  });
}
