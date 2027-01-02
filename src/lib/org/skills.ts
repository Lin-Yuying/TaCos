import crypto from "node:crypto";
import { getDb } from "@/db/client";
import { canManageAgent } from "@/lib/org/managers";
import { isWorkspaceAdmin, workspaceRole } from "@/lib/org/roles";
import { TacosError } from "@/lib/tacos-error";
import { recordAgentHistory } from "@/lib/org/agent-history";

/**
 * Workspace skills (agent org decision 9, plan items 21-22; design-final p23/04-07). Anyone in
 * the workspace adds a skill; its creator, the Owner and Co-admins change or delete it. A skill
 * mounts on agents; only an agent's manager (or a workspace admin for a shared agent) mounts,
 * unmounts or turns a mount off. Changes apply to runs that start afterwards: a run copies the
 * skills it starts with (see skillsForRun).
 */
const sqlite = () => getDb().$client;

export const SKILL_FILE = "SKILL.md";
const MAX_FILES = 50;
const MAX_FILE_BYTES = 200_000;
const MAX_SKILL_BYTES = 1_000_000;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type SkillFile = { path: string; body: string };

export type SkillSummary = {
  id: string;
  slug: string;
  name: string;
  description: string;
  createdBy: { id: string; displayName: string; avatar: string | null } | null;
  createdAt: string;
  updatedAt: string;
  mounts: { agentId: string; agentName: string; enabled: boolean }[];
};

export type SkillDetail = SkillSummary & {
  files: SkillFile[];
  history: { id: string; kind: "created" | "edited"; note: string; actorName: string | null; createdAt: string }[];
  /** The viewer may edit or delete it: its creator or a workspace admin. */
  canEdit: boolean;
};

/** What a run takes with it: the skill as it was when the run started. */
export type RunSkill = { slug: string; name: string; description: string; files: SkillFile[] };

export type SkillInput = { name: string; slug?: string; description: string; files: SkillFile[]; note?: string };

const now = () => new Date().toISOString();

function roleIn(workspaceId: string, userId: string) {
  const row = sqlite().prepare(`SELECT m.role AS role, w.created_by AS ownerId FROM workspace_members m
    JOIN workspaces w ON w.id = m.workspace_id JOIN users u ON u.id = m.user_id AND u.kind = 'person'
    WHERE m.workspace_id = ? AND m.user_id = ?`).get(workspaceId, userId) as { role: string; ownerId: string | null } | undefined;
  return row ? workspaceRole(userId, row.role, row.ownerId) : null;
}

function requirePerson(workspaceId: string, userId: string) {
  const role = roleIn(workspaceId, userId);
  if (!role) throw new TacosError("Only people in this workspace can manage skills", 403);
  return role;
}

type SkillRow = { id: string; workspace_id: string; slug: string; name: string; description: string; created_by: string; created_at: string; updated_at: string };

function skillRow(workspaceId: string, skillId: string): SkillRow {
  const row = sqlite().prepare("SELECT * FROM skills WHERE workspace_id = ? AND id = ?").get(workspaceId, skillId) as SkillRow | undefined;
  if (!row) throw new TacosError("Skill not found", 404);
  return row;
}

export function canEditSkill(workspaceId: string, userId: string, skill: { created_by: string }): boolean {
  const role = roleIn(workspaceId, userId);
  if (!role) return false;
  return skill.created_by === userId || isWorkspaceAdmin(role);
}

function assertCanEdit(workspaceId: string, userId: string, skill: SkillRow) {
  requirePerson(workspaceId, userId);
  if (!canEditSkill(workspaceId, userId, skill)) {
    throw new TacosError("Only its creator or a workspace admin can change this skill", 403);
  }
}

/** "Route by task kind" → "route-by-task-kind"; Chinese/non-ASCII names get a stable collision-free ASCII slug. */
export function skillSlug(name: string, explicitSlug?: string): string {
  const manual = (explicitSlug ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  if (SLUG.test(manual)) return manual;
  const trimmed = name.trim();
  const ascii = trimmed
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 54)
    .replace(/-+$/, "");
  const hasNonAscii = /[^\x00-\x7f]/.test(trimmed);
  if (!hasNonAscii && SLUG.test(ascii)) return ascii;
  const hash = crypto.createHash("sha256").update(trimmed || "skill").digest("hex").slice(0, 6);
  const combined = ascii ? `${ascii}-${hash}` : `skill-${hash}`;
  return combined.slice(0, 64).replace(/-+$/, "");
}

/** A relative path inside the skill folder: no absolute paths, no "..", no hidden folders. */
function cleanPath(raw: string): string {
  const parts = raw.trim().replaceAll("\\", "/").split("/").filter(Boolean);
  if (!parts.length || raw.trim().startsWith("/") || parts.some((part) => part === "." || part === ".." || part.startsWith("."))) {
    throw new TacosError(`“${raw}” is not a file path inside the skill`, 400);
  }
  return parts.join("/");
}

const SAFE_PLAIN_YAML = /^[A-Za-z0-9][A-Za-z0-9 .,/()_-]*$/;
const YAML_RESERVED = /^(true|false|yes|no|on|off|null|~)$/i;

/** The frontmatter the harnesses read: name (the slug) and description, then the body. */
export function withFrontmatter(body: string, slug: string, description: string): string {
  const normalized = body.replace(/\r\n/g, "\n").replace(/\u0085|\u2028|\u2029/g, "\n");
  const rest = normalized.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/^\n+/, "");
  const oneLine = description.replace(/[\r\n\u0085\u2028\u2029\s]+/g, " ").trim();
  const safeDesc = SAFE_PLAIN_YAML.test(oneLine) && !YAML_RESERVED.test(oneLine)
    ? oneLine
    : JSON.stringify(oneLine);
  return `---\nname: ${slug}\ndescription: ${safeDesc}\n---\n${rest}`;
}

function cleanInput(input: SkillInput): { name: string; slug: string; description: string; files: SkillFile[] } {
  const name = input.name.trim();
  if (!name) throw new TacosError("Name the skill", 400);
  if (name.length > 80) throw new TacosError("Keep the name under 80 characters", 400);
  const slug = skillSlug(name, input.slug);
  if (!SLUG.test(slug)) throw new TacosError("Use letters or numbers in the name", 400);
  const description = input.description.trim();
  if (!description) throw new TacosError("Say what the skill is for: agents choose skills by their description", 400);
  if (description.length > 300) throw new TacosError("Keep the description under 300 characters", 400);
  const seen = new Set<string>();
  const seenLower = new Set<string>();
  const dirsLower = new Set<string>();
  const files: SkillFile[] = [];
  let total = 0;
  for (const file of input.files) {
    const path = cleanPath(file.path);
    const lower = path.toLowerCase();
    if (seenLower.has(lower)) throw new TacosError(`${path} is listed twice (case-insensitive collision)`, 400);
    // Reject file/directory prefix collisions (e.g. "a" and "a/b.md").
    if (dirsLower.has(lower)) throw new TacosError(`${path} collides with a directory path`, 400);
    const parts = lower.split("/");
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      if (seenLower.has(prefix)) throw new TacosError(`${path} collides with a file at ${prefix}`, 400);
      dirsLower.add(prefix);
    }
    seen.add(path);
    seenLower.add(lower);
    const bytes = Buffer.byteLength(file.body);
    if (bytes > MAX_FILE_BYTES) throw new TacosError(`${path} is over 200 KB`, 400);
    total += bytes;
    files.push({ path, body: path === SKILL_FILE ? withFrontmatter(file.body, slug, description) : file.body });
  }
  if (!seen.has(SKILL_FILE)) throw new TacosError("A skill needs a SKILL.md", 400);
  if (files.length > MAX_FILES) throw new TacosError("A skill holds at most 50 files", 400);
  if (total > MAX_SKILL_BYTES) throw new TacosError("A skill holds at most 1 MB", 400);
  return { name, slug, description, files };
}

function assertFreeSlug(workspaceId: string, slug: string, except: string | null) {
  const taken = sqlite().prepare("SELECT id FROM skills WHERE workspace_id = ? AND slug = ? AND id <> ?").get(workspaceId, slug, except ?? "") as { id: string } | undefined;
  if (taken) throw new TacosError("A skill with this name already exists", 409);
}

function writeFiles(skillId: string, files: SkillFile[]) {
  const db = sqlite();
  db.prepare("DELETE FROM skill_files WHERE skill_id = ?").run(skillId);
  const insert = db.prepare("INSERT INTO skill_files (skill_id, path, body) VALUES (?, ?, ?)");
  for (const file of files) insert.run(skillId, file.path, file.body);
}

function addHistory(skillId: string, actorId: string, kind: "created" | "edited", note: string, at: string) {
  sqlite().prepare("INSERT INTO skill_history (id, skill_id, actor_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(crypto.randomUUID(), skillId, actorId, kind, note.trim().slice(0, 200), at);
}

export function createSkill(workspaceId: string, actorId: string, input: SkillInput, mountOn: string[] = []): SkillDetail {
  requirePerson(workspaceId, actorId);
  const clean = cleanInput(input);
  assertFreeSlug(workspaceId, clean.slug, null);
  // Mounting is the managers' call; check every agent before writing anything.
  for (const agentId of mountOn) assertMountable(workspaceId, actorId, agentId);
  const id = crypto.randomUUID();
  const at = now();
  sqlite().transaction(() => {
    sqlite().prepare("INSERT INTO skills (id, workspace_id, slug, name, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, workspaceId, clean.slug, clean.name, clean.description, actorId, at, at);
    writeFiles(id, clean.files);
    addHistory(id, actorId, "created", "", at);
    for (const agentId of mountOn) {
      insertMount(agentId, id, at);
      recordAgentHistory(agentId, actorId, "skill_mounted", { skill: clean.name });
    }
  })();
  return getSkill(workspaceId, actorId, id);
}

export function updateSkill(workspaceId: string, actorId: string, skillId: string, input: SkillInput): SkillDetail {
  const row = skillRow(workspaceId, skillId);
  assertCanEdit(workspaceId, actorId, row);
  const clean = cleanInput(input);
  assertFreeSlug(workspaceId, clean.slug, skillId);
  const at = now();
  sqlite().transaction(() => {
    sqlite().prepare("UPDATE skills SET slug = ?, name = ?, description = ?, updated_at = ? WHERE id = ?")
      .run(clean.slug, clean.name, clean.description, at, skillId);
    writeFiles(skillId, clean.files);
    addHistory(skillId, actorId, "edited", input.note ?? "", at);
  })();
  return getSkill(workspaceId, actorId, skillId);
}

export function deleteSkill(workspaceId: string, actorId: string, skillId: string): void {
  const row = skillRow(workspaceId, skillId);
  assertCanEdit(workspaceId, actorId, row);
  sqlite().transaction(() => {
    for (const table of ["skill_files", "agent_skills", "skill_history"]) {
      sqlite().prepare(`DELETE FROM ${table} WHERE skill_id = ?`).run(skillId);
    }
    sqlite().prepare("DELETE FROM skills WHERE id = ?").run(skillId);
  })();
}

function mountsOf(skillIds: string[], viewerId?: string | null): Map<string, SkillSummary["mounts"]> {
  const map = new Map<string, SkillSummary["mounts"]>();
  if (!skillIds.length) return map;
  const rows = viewerId
    ? (sqlite().prepare(`SELECT s.skill_id, s.agent_id, s.enabled, a.name, a.personal
        FROM agent_skills s JOIN workspace_agents a ON a.id = s.agent_id
        WHERE (a.personal = 0 OR (a.personal = 1 AND a.created_by = ?))
          AND s.skill_id IN (${skillIds.map(() => "?").join(",")})
        ORDER BY a.personal DESC, a.created_at, a.rowid`).all(viewerId, ...skillIds) as { skill_id: string; agent_id: string; enabled: number; name: string; personal: number }[])
    : (sqlite().prepare(`SELECT s.skill_id, s.agent_id, s.enabled, a.name, a.personal
        FROM agent_skills s JOIN workspace_agents a ON a.id = s.agent_id
        WHERE a.personal = 0 AND s.skill_id IN (${skillIds.map(() => "?").join(",")})
        ORDER BY a.created_at, a.rowid`).all(...skillIds) as { skill_id: string; agent_id: string; enabled: number; name: string; personal: number }[]);
  for (const row of rows) {
    const list = map.get(row.skill_id) ?? [];
    list.push({ agentId: row.agent_id, agentName: row.personal ? "My agent" : row.name, enabled: row.enabled === 1 });
    map.set(row.skill_id, list);
  }
  return map;
}

type SummaryRow = SkillRow & { creator_name: string | null; creator_avatar: string | null };

function summaries(rows: SummaryRow[], viewerId?: string | null): SkillSummary[] {
  const mounts = mountsOf(rows.map((row) => row.id), viewerId);
  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    createdBy: row.creator_name !== null ? { id: row.created_by, displayName: row.creator_name, avatar: row.creator_avatar } : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    mounts: mounts.get(row.id) ?? [],
  }));
}

const SUMMARY_SQL = `SELECT s.*, u.display_name AS creator_name, u.avatar AS creator_avatar FROM skills s LEFT JOIN users u ON u.id = s.created_by`;

/**
 * Team › Skills (p23/04): skills in use first, then those mounted but turned off, then those on
 * no agent; each group in the order the skills were added.
 */
export function listSkills(workspaceId: string, viewerId?: string | null): SkillSummary[] {
  const rows = summaries(
    sqlite().prepare(`${SUMMARY_SQL} WHERE s.workspace_id = ? ORDER BY s.created_at, s.rowid`).all(workspaceId) as SummaryRow[],
    viewerId
  );
  const rank = (skill: SkillSummary) => (skill.mounts.some((mount) => mount.enabled) ? 0 : skill.mounts.length ? 1 : 2);
  return rows.map((skill, index) => ({ skill, index })).sort((a, b) => rank(a.skill) - rank(b.skill) || a.index - b.index).map(({ skill }) => skill);
}

export function getSkill(workspaceId: string, viewerId: string, skillId: string): SkillDetail {
  requirePerson(workspaceId, viewerId);
  const row = sqlite().prepare(`${SUMMARY_SQL} WHERE s.workspace_id = ? AND s.id = ?`).get(workspaceId, skillId) as SummaryRow | undefined;
  if (!row) throw new TacosError("Skill not found", 404);
  const files = sqlite().prepare("SELECT path, body FROM skill_files WHERE skill_id = ? ORDER BY CASE path WHEN 'SKILL.md' THEN 0 ELSE 1 END, path")
    .all(skillId) as SkillFile[];
  const history = (sqlite().prepare(`SELECT h.id, h.kind, h.note, h.created_at, u.display_name AS actor_name FROM skill_history h
    LEFT JOIN users u ON u.id = h.actor_id WHERE h.skill_id = ? ORDER BY h.created_at DESC, h.rowid DESC`).all(skillId) as {
    id: string; kind: "created" | "edited"; note: string; created_at: string; actor_name: string | null;
  }[]).map((entry) => ({ id: entry.id, kind: entry.kind, note: entry.note, actorName: entry.actor_name, createdAt: entry.created_at }));
  return { ...summaries([row], viewerId)[0], files, history, canEdit: canEditSkill(workspaceId, viewerId, row) };
}

// --- mounts ------------------------------------------------------------------

function assertMountable(workspaceId: string, actorId: string, agentId: string) {
  const agent = sqlite().prepare("SELECT id FROM workspace_agents WHERE workspace_id = ? AND id = ?").get(workspaceId, agentId);
  if (!agent) throw new TacosError("Agent not found", 404);
  if (!canManageAgent(workspaceId, actorId, agentId)) {
    throw new TacosError("You can mount skills only on agents you manage", 403);
  }
}

function insertMount(agentId: string, skillId: string, at: string) {
  sqlite().prepare("INSERT INTO agent_skills (agent_id, skill_id, enabled, created_at) VALUES (?, ?, 1, ?) ON CONFLICT(agent_id, skill_id) DO UPDATE SET enabled = 1")
    .run(agentId, skillId, at);
}

export function mountSkill(workspaceId: string, actorId: string, agentId: string, skillId: string): void {
  const skill = skillRow(workspaceId, skillId);
  assertMountable(workspaceId, actorId, agentId);
  insertMount(agentId, skillId, now());
  recordAgentHistory(agentId, actorId, "skill_mounted", { skill: skill.name });
}

export function unmountSkill(workspaceId: string, actorId: string, agentId: string, skillId: string): void {
  const skill = skillRow(workspaceId, skillId);
  assertMountable(workspaceId, actorId, agentId);
  const result = sqlite().prepare("DELETE FROM agent_skills WHERE agent_id = ? AND skill_id = ?").run(agentId, skillId);
  if (result.changes) recordAgentHistory(agentId, actorId, "skill_unmounted", { skill: skill.name });
}

/** Turn one agent's mount on or off; the skill stays mounted. */
export function setSkillMountEnabled(workspaceId: string, actorId: string, agentId: string, skillId: string, enabled: boolean): void {
  const skill = skillRow(workspaceId, skillId);
  assertMountable(workspaceId, actorId, agentId);
  const result = sqlite().prepare("UPDATE agent_skills SET enabled = ? WHERE agent_id = ? AND skill_id = ? AND enabled <> ?").run(enabled ? 1 : 0, agentId, skillId, enabled ? 1 : 0);
  if (result.changes) recordAgentHistory(agentId, actorId, enabled ? "skill_on" : "skill_off", { skill: skill.name });
  else if (!sqlite().prepare("SELECT 1 FROM agent_skills WHERE agent_id = ? AND skill_id = ?").get(agentId, skillId)) {
    throw new TacosError("This skill is not mounted on that agent", 404);
  }
}

/** An agent's mounts, for its page (design-final p23/02: "Skills · 3 mounted, 1 off"). */
/** The skill page's switch (p23/06): on mounts it or turns the mount back on; off turns it off. */
export function setSkillOnAgent(workspaceId: string, actorId: string, agentId: string, skillId: string, on: boolean): void {
  const mounted = sqlite().prepare("SELECT 1 FROM agent_skills WHERE agent_id = ? AND skill_id = ?").get(agentId, skillId);
  if (on && !mounted) mountSkill(workspaceId, actorId, agentId, skillId);
  else setSkillMountEnabled(workspaceId, actorId, agentId, skillId, on);
}

export function agentSkills(agentId: string): { id: string; slug: string; name: string; description: string; enabled: boolean }[] {
  return (sqlite().prepare(`SELECT s.id, s.slug, s.name, s.description, m.enabled FROM agent_skills m JOIN skills s ON s.id = m.skill_id
    WHERE m.agent_id = ? ORDER BY m.created_at, m.rowid`).all(agentId) as { id: string; slug: string; name: string; description: string; enabled: number }[])
    .map((row) => ({ ...row, enabled: row.enabled === 1 }));
}

/** The mounted, turned-on skills a run of this agent starts with, files included. */
export function skillsForRun(agentId: string | null | undefined): RunSkill[] {
  if (!agentId) return [];
  const rows = sqlite().prepare(`SELECT s.id, s.slug, s.name, s.description FROM agent_skills m JOIN skills s ON s.id = m.skill_id
    WHERE m.agent_id = ? AND m.enabled = 1 ORDER BY s.slug`).all(agentId) as { id: string; slug: string; name: string; description: string }[];
  const files = sqlite().prepare("SELECT path, body FROM skill_files WHERE skill_id = ? ORDER BY path");
  return rows.map((row) => ({ slug: row.slug, name: row.name, description: row.description, files: files.all(row.id) as SkillFile[] }));
}

/** Workspace skills explicitly mentioned via @slug or @name in a turn message (even if not pinned). */
export function skillsForMention(workspaceId: string, tokens: string[]): RunSkill[] {
  const wanted = new Set(tokens.map((t) => t.trim().toLowerCase()).filter(Boolean));
  if (!wanted.size) return [];
  const rows = sqlite().prepare(`SELECT id, slug, name, description FROM skills WHERE workspace_id = ?`).all(workspaceId) as {
    id: string; slug: string; name: string; description: string;
  }[];
  const matched = rows.filter((row) => wanted.has(row.slug.toLowerCase()) || wanted.has(row.name.toLowerCase()));
  if (!matched.length) return [];
  const files = sqlite().prepare("SELECT path, body FROM skill_files WHERE skill_id = ? ORDER BY path");
  return matched.map((row) => ({ slug: row.slug, name: row.name, description: row.description, files: files.all(row.id) as SkillFile[] }));
}

/** Local machine skills the user pinned as "Always on" for My agent in this workspace. */
export function listPinnedLocalSkills(workspaceId: string, userId: string): string[] {
  const rows = sqlite()
    .prepare("SELECT slug FROM personal_local_skills WHERE workspace_id = ? AND user_id = ? AND enabled = 1 ORDER BY slug")
    .all(workspaceId, userId) as { slug: string }[];
  return rows.map((r) => r.slug);
}

export function setLocalSkillPinned(workspaceId: string, userId: string, slug: string, enabled: boolean): string[] {
  requirePerson(workspaceId, userId);
  const clean = slug.trim();
  if (!clean || clean.length > 80) throw new TacosError("Invalid skill name", 400);
  const at = now();
  if (enabled) {
    sqlite()
      .prepare(
        "INSERT INTO personal_local_skills (workspace_id, user_id, slug, enabled, updated_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT(workspace_id, user_id, slug) DO UPDATE SET enabled = 1, updated_at = ?"
      )
      .run(workspaceId, userId, clean, at, at);
  } else {
    sqlite()
      .prepare("DELETE FROM personal_local_skills WHERE workspace_id = ? AND user_id = ? AND slug = ?")
      .run(workspaceId, userId, clean);
  }
  return listPinnedLocalSkills(workspaceId, userId);
}

/** Create or update a workspace team skill cleanly (used by agent save_skill / sharing). */
export function upsertWorkspaceSkill(workspaceId: string, actorId: string, input: SkillInput, mountOn: string[] = []): SkillDetail {
  requirePerson(workspaceId, actorId);
  const clean = cleanInput(input);
  const existing = sqlite()
    .prepare("SELECT id, created_by FROM skills WHERE workspace_id = ? AND slug = ?")
    .get(workspaceId, clean.slug) as { id: string; created_by: string } | undefined;
  if (existing && canEditSkill(workspaceId, actorId, existing)) {
    const updated = updateSkill(workspaceId, actorId, existing.id, input);
    for (const agentId of mountOn) {
      try { setSkillOnAgent(workspaceId, actorId, agentId, existing.id, true); } catch {}
    }
    return updated;
  }
  return createSkill(workspaceId, actorId, input, mountOn);
}

/** An agent is gone: so are its mounts. */
export function dropAgentSkills(agentId: string): void {
  sqlite().prepare("DELETE FROM agent_skills WHERE agent_id = ?").run(agentId);
}
