import { getDb } from "@/db/client";
import { TacosError } from "@/lib/tacos-error";
import { isWorkspaceAdmin, workspaceRole } from "@/lib/org/roles";

/**
 * Official TaCos plugins (design-final p24). Main features are never plugins.
 * - Workspace plugins add fields to shared tasks, so they are on or off for everyone. Only the
 *   workspace owner or a co-admin may switch them; turning one off hides it and keeps its data.
 * - Personal plugins are installed by each member for themselves. Removing one keeps the
 *   member's data unless they ask to delete it.
 */
export const WORKSPACE_PLUGINS = ["planning"] as const;
export const PERSONAL_PLUGINS = ["insights", "daily-papers"] as const;
export type WorkspacePlugin = (typeof WORKSPACE_PLUGINS)[number];
export type PersonalPlugin = (typeof PERSONAL_PLUGINS)[number];
export type PluginId = WorkspacePlugin | PersonalPlugin;

export type PluginState = Record<PluginId, boolean>;

const sqlite = () => getDb().$client;

function assertWorkspacePlugin(plugin: string): asserts plugin is WorkspacePlugin {
  if (!(WORKSPACE_PLUGINS as readonly string[]).includes(plugin)) throw new TacosError("Unknown workspace plugin", 400);
}
function assertPersonalPlugin(plugin: string): asserts plugin is PersonalPlugin {
  if (!(PERSONAL_PLUGINS as readonly string[]).includes(plugin)) throw new TacosError("Unknown plugin", 400);
}

// Plugins belong to people; an agent member (users.kind = 'agent') has none.
function membership(workspaceId: string, userId: string) {
  return sqlite().prepare(`SELECT m.role AS role, w.created_by AS ownerId FROM workspace_members m
    JOIN workspaces w ON w.id = m.workspace_id JOIN users u ON u.id = m.user_id AND u.kind = 'person'
    WHERE m.workspace_id = ? AND m.user_id = ?`)
    .get(workspaceId, userId) as { role: string; ownerId: string | null } | undefined;
}

/** The workspace owner or a co-admin (workspace role `admin`). */
export function canManageWorkspacePlugins(workspaceId: string, userId: string): boolean {
  const m = membership(workspaceId, userId);
  return !!m && isWorkspaceAdmin(workspaceRole(userId, m.role, m.ownerId));
}

export function workspacePluginOn(workspaceId: string, plugin: WorkspacePlugin): boolean {
  const row = sqlite().prepare("SELECT enabled FROM workspace_plugins WHERE workspace_id = ? AND plugin = ?")
    .get(workspaceId, plugin) as { enabled: number } | undefined;
  return row ? row.enabled === 1 : true;
}

export function setWorkspacePlugin(workspaceId: string, actorId: string, plugin: string, on: boolean) {
  assertWorkspacePlugin(plugin);
  if (!membership(workspaceId, actorId)) throw new TacosError("Workspace not found", 404);
  if (!canManageWorkspacePlugins(workspaceId, actorId)) {
    throw new TacosError("Only the workspace owner or a co-admin can turn workspace plugins on or off", 403);
  }
  sqlite().prepare(`INSERT INTO workspace_plugins(workspace_id,plugin,enabled,updated_by,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(workspace_id,plugin) DO UPDATE SET enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(workspaceId, plugin, on ? 1 : 0, actorId, new Date().toISOString());
}

export function personalPluginInstalled(workspaceId: string, userId: string, plugin: PersonalPlugin): boolean {
  return !!sqlite().prepare("SELECT 1 FROM user_plugins WHERE workspace_id = ? AND user_id = ? AND plugin = ?")
    .get(workspaceId, userId, plugin);
}

export function installPlugin(workspaceId: string, userId: string, plugin: string) {
  assertPersonalPlugin(plugin);
  if (!membership(workspaceId, userId)) throw new TacosError("Workspace not found", 404);
  sqlite().prepare("INSERT OR IGNORE INTO user_plugins(workspace_id,user_id,plugin,installed_at) VALUES(?,?,?,?)")
    .run(workspaceId, userId, plugin, new Date().toISOString());
}

/** Remove a personal plugin. Its data stays unless `deleteData` is set. */
export function removePlugin(workspaceId: string, userId: string, plugin: string, { deleteData = false } = {}) {
  assertPersonalPlugin(plugin);
  if (!membership(workspaceId, userId)) throw new TacosError("Workspace not found", 404);
  const db = sqlite();
  db.transaction(() => {
    db.prepare("DELETE FROM user_plugins WHERE workspace_id = ? AND user_id = ? AND plugin = ?").run(workspaceId, userId, plugin);
    if (deleteData && plugin === "daily-papers") {
      db.prepare("DELETE FROM daily_papers WHERE workspace_id = ? AND user_id = ?").run(workspaceId, userId);
      db.prepare("DELETE FROM daily_paper_events WHERE workspace_id = ? AND user_id = ?").run(workspaceId, userId);
    }
  })();
}

/** Everything the sidebar and route guards need for one member. */
export function pluginState(workspaceId: string, userId: string): PluginState {
  const installed = new Set((sqlite().prepare("SELECT plugin FROM user_plugins WHERE workspace_id = ? AND user_id = ?")
    .all(workspaceId, userId) as Array<{ plugin: string }>).map((row) => row.plugin));
  return {
    planning: workspacePluginOn(workspaceId, "planning"),
    insights: installed.has("insights"),
    "daily-papers": installed.has("daily-papers"),
  };
}

/** What a plugin's settings card says about its data ("38 papers", "12 cycles, 3 initiatives"). */
export function pluginDataCounts(workspaceId: string, userId: string) {
  const one = (sql: string, ...args: string[]) => Number((sqlite().prepare(sql).get(...args) as { n: number }).n);
  return {
    papers: one("SELECT count(*) AS n FROM daily_papers WHERE workspace_id = ? AND user_id = ?", workspaceId, userId),
    cycles: one("SELECT count(*) AS n FROM cycles WHERE workspace_id = ?", workspaceId),
    initiatives: one("SELECT count(*) AS n FROM initiatives WHERE workspace_id = ?", workspaceId),
  };
}

export type PluginSettingsView = {
  state: PluginState;
  /** When the viewer installed each personal plugin; null when not installed. */
  installedAt: Record<PersonalPlugin, string | null>;
  counts: ReturnType<typeof pluginDataCounts>;
  /** People in the workspace: "On for all 5 members". */
  members: number;
  canManage: boolean;
};

/** Settings › Plugins (design-final p24/01–06) for one member. */
export function pluginSettingsView(workspaceId: string, userId: string): PluginSettingsView {
  const rows = sqlite().prepare("SELECT plugin, installed_at AS at FROM user_plugins WHERE workspace_id = ? AND user_id = ?")
    .all(workspaceId, userId) as Array<{ plugin: string; at: string }>;
  const at = new Map(rows.map((row) => [row.plugin, row.at]));
  const members = Number((sqlite().prepare(`SELECT count(*) AS n FROM workspace_members m JOIN users u ON u.id = m.user_id AND u.kind = 'person'
    WHERE m.workspace_id = ?`).get(workspaceId) as { n: number }).n);
  return {
    state: pluginState(workspaceId, userId),
    installedAt: { insights: at.get("insights") ?? null, "daily-papers": at.get("daily-papers") ?? null },
    counts: pluginDataCounts(workspaceId, userId),
    members,
    canManage: canManageWorkspacePlugins(workspaceId, userId),
  };
}
