import crypto from "node:crypto";
import { getDb } from "@/db/client";
import { TacosError } from "@/lib/tacos-error";
import { queueAutomationRun } from "@/lib/org/proactive";
import { automationSchedule, type PersonalAutomation } from "@/lib/org/personal-automation-text";

/**
 * Plan item 13 (decision 18, design-final p16/05): a person's own automations. Each is a time
 * of day on some days of the week and what to ask My agent then. They live in automation_rules
 * with owner_user_id set, so the workspace's Automations page and its event and due-date
 * triggers never see them; only their person lists, adds, switches or removes them. When the
 * time comes, My agent runs once that day, read-only (see queueAutomationRun): it acts on
 * nobody's tasks and suggests changes to its person instead.
 *
 * The built-in template "Every day at 9:00, sort my Inbox" is listed for everyone, off, and
 * is written as a rule the first time its person switches it on.
 */
export type { PersonalAutomation };

const TRIGGER = "personal.schedule";
export const SORT_INBOX_TEMPLATE = {
  template: "sort-inbox",
  name: "sort my Inbox",
  detail: "List what is new and the commitments due today",
  prompt: "Sort my Inbox: list what is new since yesterday, and the commitments due today. Conclusion first.",
  at: "09:00",
  days: [0, 1, 2, 3, 4, 5, 6],
};

type Spec = { at: string; days: number[]; template?: string; detail: string; prompt: string };
type Row = { id: string; name: string; enabled: number; trigger: string; actions: string; last_run_at: string | null; created_at: string };

const sqlite = () => getDb().$client;

function member(workspaceId: string, userId: string) {
  const row = sqlite().prepare("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?").get(workspaceId, userId);
  if (!row) throw new TacosError("Not a member of this workspace", 403);
}

function spec(row: Row): Spec | null {
  try {
    const value = JSON.parse(row.actions) as Spec[];
    return value[0] && typeof value[0].at === "string" ? value[0] : null;
  } catch {
    return null;
  }
}

function view(row: Row): PersonalAutomation | null {
  const one = spec(row);
  if (!one) return null;
  return {
    id: row.id, name: row.name, detail: one.detail, at: one.at, days: one.days, enabled: Boolean(row.enabled),
    template: one.template ?? null, lastRunAt: row.last_run_at,
  };
}

function rows(workspaceId: string, userId: string): Row[] {
  return sqlite().prepare(`SELECT id, name, enabled, trigger, actions, last_run_at, created_at FROM automation_rules
    WHERE workspace_id = ? AND owner_user_id = ? AND trigger = ? ORDER BY created_at`).all(workspaceId, userId, TRIGGER) as Row[];
}

/** The person's automations: the template first (off until they switch it on), then theirs. */
export function listPersonalAutomations(workspaceId: string, userId: string): PersonalAutomation[] {
  member(workspaceId, userId);
  const mine = rows(workspaceId, userId).map(view).filter((one): one is PersonalAutomation => Boolean(one));
  const template = mine.find((one) => one.template === SORT_INBOX_TEMPLATE.template);
  const head: PersonalAutomation = template ?? {
    id: `template:${SORT_INBOX_TEMPLATE.template}`, name: SORT_INBOX_TEMPLATE.name, detail: SORT_INBOX_TEMPLATE.detail,
    at: SORT_INBOX_TEMPLATE.at, days: SORT_INBOX_TEMPLATE.days, enabled: false, template: SORT_INBOX_TEMPLATE.template, lastRunAt: null,
  };
  return [head, ...mine.filter((one) => one !== template)];
}

function asTime(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new TacosError("Pick a time, e.g. 09:00", 400);
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

function asDays(value: unknown): number[] {
  const days = Array.isArray(value) ? [...new Set(value.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort() as number[] : [];
  if (!days.length) throw new TacosError("Pick at least one day", 400);
  return days;
}

function insert(workspaceId: string, userId: string, name: string, enabled: boolean, one: Spec): string {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  // last_run_at starts now: one added or switched on after today's time first runs next time, not at once.
  sqlite().prepare(`INSERT INTO automation_rules(id, workspace_id, name, enabled, created_by, updated_by, trigger, conditions, actions, owner_user_id, last_run_at, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`).run(id, workspaceId, name, enabled ? 1 : 0, userId, userId, TRIGGER, JSON.stringify([one]), userId, now, now, now);
  return id;
}

export function addPersonalAutomation(workspaceId: string, userId: string, input: { name: unknown; detail?: unknown; at: unknown; days: unknown }): PersonalAutomation {
  member(workspaceId, userId);
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  if (!name) throw new TacosError("Say what My agent should do", 400);
  const detail = typeof input.detail === "string" ? input.detail.trim().slice(0, 1000) : "";
  const at = asTime(input.at);
  const days = asDays(input.days);
  const id = insert(workspaceId, userId, name, true, { at, days, detail, prompt: detail ? `${name}: ${detail}` : name });
  return listPersonalAutomations(workspaceId, userId).find((one) => one.id === id)!;
}

function own(workspaceId: string, userId: string, id: string): Row {
  const row = sqlite().prepare(`SELECT id, name, enabled, trigger, actions, last_run_at, created_at, owner_user_id FROM automation_rules
    WHERE id = ? AND workspace_id = ? AND trigger = ?`).get(id, workspaceId, TRIGGER) as (Row & { owner_user_id: string }) | undefined;
  if (!row) throw new TacosError("Automation not found", 404);
  // Someone else's is refused, not hidden, as with memories.
  if (row.owner_user_id !== userId) throw new TacosError("This automation belongs to someone else", 403);
  return row;
}

/** Switches one on or off; the template is written as the person's rule the first time. */
export function setPersonalAutomationEnabled(workspaceId: string, userId: string, id: string, enabled: boolean): PersonalAutomation[] {
  member(workspaceId, userId);
  if (id === `template:${SORT_INBOX_TEMPLATE.template}`) {
    const existing = rows(workspaceId, userId).find((row) => spec(row)?.template === SORT_INBOX_TEMPLATE.template);
    if (existing) id = existing.id;
    else {
      const { template, name, detail, prompt, at, days } = SORT_INBOX_TEMPLATE;
      insert(workspaceId, userId, name, enabled, { template, detail, prompt, at, days });
      return listPersonalAutomations(workspaceId, userId);
    }
  }
  own(workspaceId, userId, id);
  const now = new Date().toISOString();
  sqlite().prepare(`UPDATE automation_rules SET enabled = ?, updated_by = ?, updated_at = ?, last_run_at = CASE WHEN ? = 1 AND enabled = 0 THEN ? ELSE last_run_at END
    WHERE id = ?`).run(enabled ? 1 : 0, userId, now, enabled ? 1 : 0, now, id);
  return listPersonalAutomations(workspaceId, userId);
}

export function removePersonalAutomation(workspaceId: string, userId: string, id: string): PersonalAutomation[] {
  member(workspaceId, userId);
  const row = own(workspaceId, userId, id);
  if (spec(row)?.template) throw new TacosError("The template can be switched off, not removed", 400);
  sqlite().prepare("DELETE FROM automation_rules WHERE id = ?").run(id);
  return listPersonalAutomations(workspaceId, userId);
}

/** The local time this rule is due on `now`'s day, or null when it does not run that day. */
function dueAt(one: Spec, now: Date): Date | null {
  if (!one.days.includes(now.getDay())) return null;
  const [hours, minutes] = one.at.split(":").map(Number);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes);
}

/**
 * Called by the automation scheduler each minute: every switched-on personal automation whose
 * time today has come and that has not run since then queues one run of its person's agent.
 * A server that was down at 9:00 runs it when it comes back the same day, once.
 */
export async function runDuePersonalAutomations(now: Date = new Date()): Promise<string[]> {
  const due = sqlite().prepare(`SELECT r.id, r.workspace_id, r.owner_user_id, r.name, r.enabled, r.trigger, r.actions, r.last_run_at, r.created_at
    FROM automation_rules r
    JOIN workspaces w ON w.id = r.workspace_id AND w.deleted_at IS NULL
    JOIN workspace_members m ON m.workspace_id = r.workspace_id AND m.user_id = r.owner_user_id
    JOIN users u ON u.id = r.owner_user_id AND u.kind = 'person'
    WHERE r.trigger = ? AND r.enabled = 1 AND r.owner_user_id IS NOT NULL`).all(TRIGGER) as (Row & { workspace_id: string; owner_user_id: string })[];
  const started: string[] = [];
  for (const row of due) {
    const one = spec(row);
    const at = one && dueAt(one, now);
    if (!one || !at || at > now) continue;
    if (row.last_run_at && new Date(row.last_run_at) >= at) continue;
    // Marked first, so a second scheduler tick or process does not start it again.
    const claimed = sqlite().prepare("UPDATE automation_rules SET last_run_at = ? WHERE id = ? AND (last_run_at IS NULL OR last_run_at < ?)")
      .run(now.toISOString(), row.id, at.toISOString());
    if (!claimed.changes) continue;
    const title = `${automationSchedule(one.at, one.days)}, ${row.name}`;
    const run = await queueAutomationRun({ workspaceId: row.workspace_id, userId: row.owner_user_id, automationId: row.id, title, message: one.prompt });
    if (run) started.push(run);
  }
  return started;
}
