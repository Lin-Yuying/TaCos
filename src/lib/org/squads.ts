import type Database from "better-sqlite3";
import { getDb } from "@/db/client";
import { isWorkspaceAdmin, workspaceRole } from "@/lib/org/roles";
import { mentionText, normalizeUsername, parseMentions } from "@/lib/mentions";
import { TacosError } from "@/lib/tacos-error";

/**
 * Squads (agent org decision 6, plan items 23-25; design-final p22, p01/04, p02/01).
 *
 * A squad is led by a shared agent and has members: people and shared agents, never personal
 * agents. A task assigned to a squad carries issues.squad_id; the squad is not an assignee.
 * Assigning wakes only the leader. The leader routes: it @mentions the member who should do the
 * next part and does not do the work. A member's run ends and the leader wakes again. When the
 * leader's reply mentions no member, the task goes to review.
 *
 * Hand-off limits: 3 rounds between the same two members on a task, or 20 hand-offs in the
 * squad in 24 hours. At either limit no run starts, the task is back with the leader, and the
 * leader's manager is notified. A person's reply on the task wakes the leader, and the rounds
 * on that task count again from zero.
 *
 * Who may change a squad: a workspace admin (Owner, Co-admin) or the leader's manager.
 */
const sqlite = () => getDb().$client;

export const ROUNDS_LIMIT = 3;
export const DAILY_LIMIT = 20;
const DAY_MS = 24 * 60 * 60_000;

export type SquadMemberInput = { userId: string; roleNote?: string };
export type SquadInput = {
  name: string;
  description?: string;
  leaderAgentId: string;
  instructions?: string;
  dailyLimit?: number;
  members: SquadMemberInput[];
};

export type SquadMember = {
  userId: string;
  kind: "person" | "agent";
  /** For a shared agent: its workspace_agents id. */
  agentId: string | null;
  name: string;
  avatar: string | null;
  roleNote: string;
  managerName: string | null;
  /** A person's username, which their @mention uses. */
  username: string;
};

export type Squad = {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  instructions: string;
  leader: { agentId: string; userId: string | null; name: string; avatar: string | null; purpose: string; managerId: string | null; managerName: string | null };
  members: SquadMember[];
  dailyLimit: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

type SquadRow = {
  id: string; workspace_id: string; name: string; description: string; leader_agent_id: string; instructions: string;
  daily_limit?: number | null;
  created_by: string; created_at: string; updated_at: string;
};

const now = () => new Date().toISOString();

function roleIn(workspaceId: string, userId: string) {
  const row = sqlite().prepare(`SELECT m.role AS role, w.created_by AS ownerId FROM workspace_members m
    JOIN workspaces w ON w.id = m.workspace_id JOIN users u ON u.id = m.user_id AND u.kind = 'person'
    WHERE m.workspace_id = ? AND m.user_id = ?`).get(workspaceId, userId) as { role: string; ownerId: string | null } | undefined;
  return row ? workspaceRole(userId, row.role, row.ownerId) : null;
}

/** A workspace admin, or the manager of the squad's leader. */
export function canManageSquad(workspaceId: string, userId: string, leaderAgentId: string): boolean {
  const role = roleIn(workspaceId, userId);
  if (!role) return false;
  if (isWorkspaceAdmin(role)) return true;
  const leader = sqlite().prepare("SELECT manager_id FROM workspace_agents WHERE workspace_id = ? AND id = ? AND personal = 0")
    .get(workspaceId, leaderAgentId) as { manager_id: string | null } | undefined;
  return leader?.manager_id === userId;
}

function squadRow(workspaceId: string, squadId: string): SquadRow {
  const row = sqlite().prepare("SELECT * FROM squads WHERE workspace_id = ? AND id = ?").get(workspaceId, squadId) as SquadRow | undefined;
  if (!row) throw new TacosError("Squad not found", 404);
  return row;
}

/** The leader must be a shared agent in this workspace. */
function assertLeader(workspaceId: string, agentId: string) {
  const agent = sqlite().prepare("SELECT personal FROM workspace_agents WHERE workspace_id = ? AND id = ?").get(workspaceId, agentId) as { personal: number } | undefined;
  if (!agent) throw new TacosError("Leader not found", 404);
  if (agent.personal) throw new TacosError("Only a shared agent can lead a squad", 400);
}

/** People in the workspace and shared agents. A personal agent can't join (p22/04). */
function assertMembers(workspaceId: string, leaderAgentId: string, members: SquadMemberInput[]): SquadMemberInput[] {
  const seen = new Set<string>();
  const out: SquadMemberInput[] = [];
  const leaderUser = (sqlite().prepare("SELECT user_id FROM workspace_agents WHERE id = ?").get(leaderAgentId) as { user_id: string | null } | undefined)?.user_id;
  for (const member of members) {
    if (seen.has(member.userId)) continue;
    seen.add(member.userId);
    if (member.userId === leaderUser) throw new TacosError("The leader is not also a member", 400);
    const row = sqlite().prepare(`SELECT u.kind, a.personal FROM workspace_members m JOIN users u ON u.id = m.user_id
      LEFT JOIN workspace_agents a ON a.user_id = m.user_id AND a.workspace_id = m.workspace_id
      WHERE m.workspace_id = ? AND m.user_id = ?`).get(workspaceId, member.userId) as { kind: string; personal: number | null } | undefined;
    if (!row) throw new TacosError("Not in this workspace", 400);
    if (row.kind !== "person" && row.personal === null) throw new TacosError("Only people and shared agents can join a squad", 400);
    if (row.personal) throw new TacosError("Personal agents can’t join a squad", 400);
    out.push({ userId: member.userId, roleNote: (member.roleNote ?? "").trim().slice(0, 200) });
  }
  return out;
}

function clean(input: SquadInput) {
  const name = input.name.trim();
  if (!name) throw new TacosError("A squad needs a name", 400);
  if (name.length > 80) throw new TacosError("Squad name is too long (80 characters max)", 400);
  const instructions = (input.instructions ?? "").trim();
  if (instructions.length > 4000) throw new TacosError("Instructions are too long (4,000 characters max)", 400);
  const dailyLimit =
    typeof input.dailyLimit === "number" && Number.isFinite(input.dailyLimit)
      ? Math.max(1, Math.min(500, Math.floor(input.dailyLimit)))
      : DAILY_LIMIT;
  return { name, description: (input.description ?? "").trim().slice(0, 200), instructions, dailyLimit };
}

export function recordSquadHistory(squadId: string, actorId: string | null, kind: string, data: Record<string, string> = {}): void {
  sqlite().prepare("INSERT INTO squad_history (id, squad_id, actor_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(crypto.randomUUID(), squadId, actorId, kind, JSON.stringify(data), now());
}

function userName(userId: string): string {
  return (sqlite().prepare("SELECT display_name FROM users WHERE id = ?").get(userId) as { display_name: string } | undefined)?.display_name ?? "Someone";
}

export function createSquad(workspaceId: string, actorId: string, input: SquadInput): Squad {
  const fields = clean(input);
  assertLeader(workspaceId, input.leaderAgentId);
  if (!canManageSquad(workspaceId, actorId, input.leaderAgentId)) {
    throw new TacosError("Only a workspace admin or the leader’s manager can set up this squad", 403);
  }
  const members = assertMembers(workspaceId, input.leaderAgentId, input.members);
  const id = crypto.randomUUID();
  const at = now();
  const db = sqlite();
  db.transaction(() => {
    db.prepare(`INSERT INTO squads (id, workspace_id, name, description, leader_agent_id, instructions, daily_limit, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, workspaceId, fields.name, fields.description, input.leaderAgentId, fields.instructions, fields.dailyLimit, actorId, at, at);
    const add = db.prepare("INSERT INTO squad_members (squad_id, user_id, role_note, created_at) VALUES (?, ?, ?, ?)");
    for (const member of members) add.run(id, member.userId, member.roleNote, at);
    recordSquadHistory(id, actorId, "created");
  })();
  return getSquad(workspaceId, id);
}

/** Saves Squad settings. Each real change leaves one Activity row; saving the same values leaves none. */
export function updateSquad(workspaceId: string, actorId: string, squadId: string, input: SquadInput): Squad {
  const before = squadRow(workspaceId, squadId);
  if (!canManageSquad(workspaceId, actorId, before.leader_agent_id)) {
    throw new TacosError("Only a workspace admin or the leader’s manager can change this squad", 403);
  }
  const fields = clean(input);
  assertLeader(workspaceId, input.leaderAgentId);
  if (input.leaderAgentId !== before.leader_agent_id && !canManageSquad(workspaceId, actorId, input.leaderAgentId)) {
    throw new TacosError("Only a workspace admin or the new leader’s manager can assign that leader", 403);
  }
  const members = assertMembers(workspaceId, input.leaderAgentId, input.members);
  const db = sqlite();
  db.transaction(() => {
    db.prepare("UPDATE squads SET name = ?, description = ?, leader_agent_id = ?, instructions = ?, daily_limit = ?, updated_at = ? WHERE id = ?")
      .run(fields.name, fields.description, input.leaderAgentId, fields.instructions, fields.dailyLimit, now(), squadId);
    if (before.name !== fields.name) recordSquadHistory(squadId, actorId, "renamed", { from: before.name, to: fields.name });
    if (before.leader_agent_id !== input.leaderAgentId) recordSquadHistory(squadId, actorId, "leader", { from: before.leader_agent_id, to: input.leaderAgentId });
    if (before.instructions !== fields.instructions) {
      recordSquadHistory(squadId, actorId, "instructions", { note: instructionsNote(before.instructions, fields.instructions) });
    }
    const old = db.prepare("SELECT user_id, role_note FROM squad_members WHERE squad_id = ?").all(squadId) as { user_id: string; role_note: string }[];
    const oldBy = new Map(old.map((row) => [row.user_id, row.role_note]));
    const nextIds = new Set(members.map((member) => member.userId));
    for (const row of old) {
      if (nextIds.has(row.user_id)) continue;
      db.prepare("DELETE FROM squad_members WHERE squad_id = ? AND user_id = ?").run(squadId, row.user_id);
      recordSquadHistory(squadId, actorId, "member_removed", { userId: row.user_id, name: userName(row.user_id) });
    }
    for (const member of members) {
      const note = member.roleNote ?? "";
      if (!oldBy.has(member.userId)) {
        db.prepare("INSERT INTO squad_members (squad_id, user_id, role_note, created_at) VALUES (?, ?, ?, ?)").run(squadId, member.userId, note, now());
        recordSquadHistory(squadId, actorId, "member_added", { userId: member.userId, name: userName(member.userId), role: note });
      } else if (oldBy.get(member.userId) !== note) {
        db.prepare("UPDATE squad_members SET role_note = ? WHERE squad_id = ? AND user_id = ?").run(note, squadId, member.userId);
        recordSquadHistory(squadId, actorId, "member_role", { userId: member.userId, name: userName(member.userId), role: note });
      }
    }
  })();
  return getSquad(workspaceId, squadId);
}

/** "Added: ask Sam when a task needs a judgement about the science" (p22/06). */
function instructionsNote(before: string, after: string): string {
  const sentences = (text: string) => text.split(/(?<=[.!?。])\s+|\n+/).map((part) => part.trim().replace(/[.。]$/, "")).filter(Boolean);
  const had = new Set(sentences(before).map((part) => part.toLowerCase()));
  const added = sentences(after).filter((part) => !had.has(part.toLowerCase()));
  if (!before.trim()) return "Added instructions";
  if (!after.trim()) return "Removed the instructions";
  if (added.length === 1) {
    const first = added[0].split(/,\s*|;\s*/).at(-1)!.trim();
    return `Added: ${first.charAt(0).toLowerCase()}${first.slice(1)}`;
  }
  return added.length ? `Added ${added.length} sentences` : "Edited the instructions";
}

/** Deleting a squad leaves its tasks where they are, without a squad. */
export function deleteSquad(workspaceId: string, actorId: string, squadId: string): void {
  const row = squadRow(workspaceId, squadId);
  if (!canManageSquad(workspaceId, actorId, row.leader_agent_id)) {
    throw new TacosError("Only a workspace admin or the leader’s manager can delete this squad", 403);
  }
  const db = sqlite();
  db.transaction(() => {
    db.prepare("UPDATE issues SET squad_id = NULL WHERE squad_id = ?").run(squadId);
    db.prepare("DELETE FROM squad_members WHERE squad_id = ?").run(squadId);
    db.prepare("DELETE FROM squad_handoffs WHERE squad_id = ?").run(squadId);
    db.prepare("DELETE FROM squad_history WHERE squad_id = ?").run(squadId);
    db.prepare("DELETE FROM squads WHERE id = ?").run(squadId);
  })();
}

function membersOf(squadId: string): SquadMember[] {
  const rows = sqlite().prepare(`SELECT m.user_id, m.role_note, u.kind, u.username, u.display_name, u.avatar, a.id AS agent_id, a.name AS agent_name, mu.display_name AS manager_name
    FROM squad_members m JOIN users u ON u.id = m.user_id
    LEFT JOIN workspace_agents a ON a.user_id = m.user_id AND a.personal = 0
    LEFT JOIN users mu ON mu.id = a.manager_id
    WHERE m.squad_id = ? ORDER BY m.created_at, m.rowid`).all(squadId) as {
    user_id: string; role_note: string; kind: string; username: string; display_name: string; avatar: string | null; agent_id: string | null; agent_name: string | null; manager_name: string | null;
  }[];
  return rows.map((row) => ({
    userId: row.user_id,
    kind: row.agent_id ? "agent" : "person",
    agentId: row.agent_id,
    name: row.agent_name ?? row.display_name,
    avatar: row.avatar,
    roleNote: row.role_note,
    managerName: row.manager_name,
    username: row.username,
  }));
}

function toSquad(row: SquadRow): Squad {
  const leader = sqlite().prepare(`SELECT a.id, a.user_id, a.name, a.description, a.manager_id, u.avatar, mu.display_name AS manager_name
    FROM workspace_agents a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users mu ON mu.id = a.manager_id WHERE a.id = ?`).get(row.leader_agent_id) as {
    id: string; user_id: string | null; name: string; description: string | null; manager_id: string | null; avatar: string | null; manager_name: string | null;
  } | undefined;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    leader: {
      agentId: row.leader_agent_id,
      userId: leader?.user_id ?? null,
      name: leader?.name ?? "Leader",
      avatar: leader?.avatar ?? null,
      purpose: leader?.description ?? "",
      managerId: leader?.manager_id ?? null,
      managerName: leader?.manager_name ?? null,
    },
    members: membersOf(row.id),
    dailyLimit: typeof row.daily_limit === "number" && row.daily_limit > 0 ? row.daily_limit : DAILY_LIMIT,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getSquad(workspaceId: string, squadId: string): Squad {
  return toSquad(squadRow(workspaceId, squadId));
}

export function listSquads(workspaceId: string): Squad[] {
  const rows = sqlite().prepare("SELECT * FROM squads WHERE workspace_id = ? ORDER BY created_at, rowid").all(workspaceId) as SquadRow[];
  return rows.map(toSquad);
}

/** The squad a live (non-deleted) task is assigned to, if any. */
export function squadOfIssue(issueId: string): Squad | null {
  const row = sqlite().prepare("SELECT s.* FROM issues i JOIN squads s ON s.id = i.squad_id WHERE i.id = ? AND i.deleted_at IS NULL").get(issueId) as SquadRow | undefined;
  return row ? toSquad(row) : null;
}

/** Hand-offs in the squad in the last 24 hours ("Today 5 of 20", p22/01). */
export function handoffsToday(squadId: string, at = Date.now()): number {
  return (sqlite().prepare("SELECT COUNT(*) AS n FROM squad_handoffs WHERE squad_id = ? AND created_at > ?")
    .get(squadId, new Date(at - DAY_MS).toISOString()) as { n: number }).n;
}

/** Since the last limit or a person's reply on the task, the rounds count again from zero. */
export function roundsBetween(issueId: string, a: string, b: string): number {
  const reset = (sqlite().prepare("SELECT MAX(created_at) AS at FROM events WHERE issue_id = ? AND type IN ('squad_handoff_limit', 'squad_reply')")
    .get(issueId) as { at: string | null }).at ?? "";
  return (sqlite().prepare(`SELECT COUNT(*) AS n FROM squad_handoffs WHERE issue_id = ? AND created_at > ?
    AND ((from_agent_id = ? AND to_agent_id = ?) OR (from_agent_id = ? AND to_agent_id = ?))`).get(issueId, reset, a, b, b, a) as { n: number }).n;
}

/**
 * What a run on a squad task is told, after the task itself. The leader learns the members and
 * how to hand them work; a member learns whose squad it is. Both get the squad's instructions.
 */
export function squadBrief(issueId: string | null | undefined, agentId: string | null | undefined): string {
  if (!issueId || !agentId) return "";
  const squad = squadOfIssue(issueId);
  if (!squad) return "";
  const instructions = squad.instructions ? `\n\nInstructions for ${squad.name}:\n${squad.instructions}` : "";
  if (squad.leader.agentId === agentId) {
    const roster = squad.members.map((member) => {
      // By name, so the comment reads "@Builder" on the timeline; a person by their username.
      const handle = member.agentId ? mentionText(member.name) : mentionText(member.username);
      return `- ${member.name} (${handle})${member.roleNote ? `: ${member.roleNote}` : ""}${member.kind === "person" ? " (a person; mentioning notifies them)" : ""}`;
    }).join("\n");
    return [
      `You lead ${squad.name} on this task. You route work and never do it yourself.`,
      "To hand a part to a member, write their handle at the start of a line in your reply, followed by what they should do. Each member you mention starts work once your reply is posted.",
      "When every part is done and nothing is left to hand out, mention no one: say what was done, and the task goes to review.",
      `Members:\n${roster}`,
    ].join("\n\n") + instructions;
  }
  return `This task belongs to ${squad.name}; ${squad.leader.name} leads it. Do your part and reply with what you did. ${squad.leader.name} reads your reply and decides what happens next.${instructions}`;
}

type RunInfo = { id: string; workspaceId: string; issueId: string; userId: string; agentId: string | null; createdAt: string };

/** Members a leader's reply mentions, by handle (@agent.<id>) or by name (@Builder, @[Literature Scout]). */
function mentionedMembers(squad: Squad, text: string): SquadMember[] {
  const names = new Set(parseMentions(text));
  return squad.members.filter((member) => {
    if (member.agentId && names.has(`agent.${member.agentId}`.toLowerCase())) return true;
    if (member.kind === "person") return names.has(normalizeUsername(member.username));
    return names.has(normalizeUsername(member.name)) || names.has(normalizeUsername(member.name.split(" ")[0]));
  });
}

async function event(issueId: string, type: string, data: Record<string, unknown>, agentName: string) {
  const { recordEvent } = await import("@/lib/issues");
  await recordEvent(issueId, type, data, { kind: "key", label: agentName, via: "mcp", byAgent: true });
}

/**
 * A run on a squad task finished with this reply. Returns whether the run asks for review: only
 * the leader's reply that hands nothing out does. A leader's reply that mentions members starts
 * their runs, within the limits; a member's finished run wakes the leader.
 */
export async function afterSquadRun(run: RunInfo, reply: string): Promise<{ review: boolean }> {
  const squad = squadOfIssue(run.issueId);
  if (!squad || !run.agentId) return { review: true };
  const { startAssignedRun, hasOpenRun } = await import("@/lib/agent-delegation");
  if (run.agentId === squad.leader.agentId) {
    const targets = mentionedMembers(squad, reply).filter((member) => member.agentId);
    const people = mentionedMembers(squad, reply).filter((member) => !member.agentId);
    if (!targets.length) {
      if (!people.length) await event(run.issueId, "squad_to_review", { squadId: squad.id, leader: squad.leader.name, reviewerId: run.userId, reviewerName: userName(run.userId) }, squad.leader.name);
      return { review: !people.length };
    }
    // The member whose finished run woke the leader: the hand-off is from them to the next.
    const from = sqlite().prepare(`SELECT agent_id FROM agent_runs WHERE issue_id = ? AND agent_id IS NOT NULL AND agent_id != ?
      AND status = 'done' AND finished_at <= ? ORDER BY finished_at DESC LIMIT 1`).get(run.issueId, squad.leader.agentId, now()) as { agent_id: string } | undefined;
    const fromId = from?.agent_id ?? squad.leader.agentId;
    const started: SquadMember[] = [];
    // One timeline row per reply: "Triage @mentioned Builder and Literature Scout" (p22/06).
    const said = async () => {
      if (!started.length) return;
      await event(run.issueId, "squad_dispatched", {
        squadId: squad.id, leader: squad.leader.name, members: started.map((member) => member.name), memberAgentIds: started.map((member) => member.agentId),
      }, squad.leader.name);
    };
    for (const member of targets) {
      const toId = member.agentId!;
      if (toId === run.agentId) continue;
      if (await hasOpenRun(run.issueId, toId)) continue;
      const limit = sqlite().transaction(() => {
        const maxDaily = squad.dailyLimit || DAILY_LIMIT;
        const currentLimit = fromId !== squad.leader.agentId && fromId !== toId && roundsBetween(run.issueId, fromId, toId) >= ROUNDS_LIMIT
          ? { kind: "rounds" as const, other: squad.members.find((entry) => entry.agentId === fromId)?.name ?? "Another member" }
          : handoffsToday(squad.id) >= maxDaily ? { kind: "daily" as const, other: "" } : null;
        if (currentLimit) return currentLimit;
        sqlite().prepare("INSERT INTO squad_handoffs (id, squad_id, issue_id, from_agent_id, to_agent_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(crypto.randomUUID(), squad.id, run.issueId, fromId, toId, now());
        return null;
      }).immediate();
      if (limit) {
        await said();
        await reachLimit(squad, run, limit.kind, limit.other, member.name);
        return { review: false };
      }
      started.push(member);
      await startAssignedRun({ workspaceId: run.workspaceId, issueId: run.issueId, userId: run.userId, agentId: toId, assign: false, note: `${squad.leader.name}, who leads ${squad.name}, handed you a part of this task. Its reply is the latest comment.` });
    }
    await said();
    return { review: false };
  }
  // A member finished its part: the leader wakes, unless it is already at work on the task.
  const name = squad.members.find((member) => member.agentId === run.agentId)?.name ?? "A member";
  await event(run.issueId, "squad_part_done", { squadId: squad.id, member: name, memberAgentId: run.agentId, summary: firstLine(reply) }, name);
  if (await hasOpenRun(run.issueId, squad.leader.agentId)) return { review: false };
  const still = squad.members.filter((member) => member.agentId && member.agentId !== run.agentId).map((member) => member.agentId!);
  const working: string[] = [];
  for (const id of still) if (await hasOpenRun(run.issueId, id)) working.push(squad.members.find((member) => member.agentId === id)!.name);
  const note = working.length ? `${name} is done, waiting for ${working.join(" and ")}` : `${name} is done`;
  await event(run.issueId, "squad_leader_woke", { squadId: squad.id, leader: squad.leader.name, note }, squad.leader.name);
  await startAssignedRun({ workspaceId: run.workspaceId, issueId: run.issueId, userId: run.userId, agentId: squad.leader.agentId, assign: false, note: `${note}. Read the latest comments and decide what happens next.` });
  return { review: false };
}

/** "two names still disagree with the notes": the first sentence of a reply, for the timeline. */
function firstLine(text: string): string {
  const line = text.trim().split(/\n+/)[0] ?? "";
  const sentence = line.split(/(?<=[.!?])\s/)[0] ?? line;
  return sentence.replace(/[.!]$/, "").slice(0, 160);
}

async function reachLimit(squad: Squad, run: RunInfo, kind: "rounds" | "daily", a: string, b: string) {
  const detail = kind === "rounds"
    ? `${a} and ${b} went back and forth ${ROUNDS_LIMIT} times.`
    : `${squad.name} handed work on ${squad.dailyLimit || DAILY_LIMIT} times in 24 hours.`;
  await event(run.issueId, "squad_handoff_limit", { squadId: squad.id, leader: squad.leader.name, kind, a, b, rounds: ROUNDS_LIMIT, detail }, squad.leader.name);
  const managerId = squad.leader.managerId;
  if (!managerId) return;
  const { notify } = await import("@/lib/issues");
  const issue = sqlite().prepare("SELECT identifier, title FROM issues WHERE id = ?").get(run.issueId) as { identifier: string; title: string };
  await notify({
    workspaceId: run.workspaceId,
    userId: managerId,
    issueId: run.issueId,
    type: "squad_handoff_limit",
    body: issue.identifier,
    data: { actorName: squad.leader.name, task: issue.identifier, title: issue.title },
  }).catch(() => {});
}

/** Assign a task to a squad (or take it off one with null). Wakes only the leader. */
export async function assignIssueToSquad(workspaceId: string, actorId: string, issueId: string, squadId: string | null): Promise<void> {
  if (!roleIn(workspaceId, actorId)) throw new TacosError("Only people in this workspace can assign tasks", 403);
  const { assertProjectAccess, findVisibleIssueRow, recordEvent } = await import("@/lib/issues");
  const visible = await findVisibleIssueRow(workspaceId, issueId, actorId);
  if (!visible) throw new TacosError("Task not found", 404);
  await assertProjectAccess(workspaceId, visible.projectId, actorId, "edit");
  if (visible.squadId === squadId) return;
  const squad = squadId ? getSquad(workspaceId, squadId) : null;
  const { cancelAgentRun, startAssignedRun } = await import("@/lib/agent-delegation");
  if (visible.squadId) {
    // Off the old squad: its leader and members stop work on the task.
    const old = getSquad(workspaceId, visible.squadId);
    for (const agentId of [old.leader.agentId, ...old.members.map((member) => member.agentId).filter(Boolean) as string[]]) {
      await cancelAgentRun(workspaceId, visible.id, agentId);
    }
  }
  sqlite().prepare("UPDATE issues SET squad_id = ?, updated_at = ? WHERE id = ?").run(squadId, now(), visible.id);
  await recordEvent(visible.id, squad ? "squad_assigned" : "squad_unassigned", squad ? { squadId: squad.id, squad: squad.name } : {}, { kind: "user", userId: actorId, displayName: userName(actorId) });
  if (squad) await startAssignedRun({ workspaceId, issueId: visible.id, userId: actorId, agentId: squad.leader.agentId, assign: false });
}

/**
 * A person replied on a squad task without mentioning an agent: the leader wakes to read it, and
 * the rounds count from zero again ("Reply with a decision", p22/02).
 */
export async function wakeLeaderOnReply(input: { workspaceId: string; issueId: string; actorUserId: string; mentionsAgent: boolean }): Promise<void> {
  if (input.mentionsAgent) return;
  const squad = squadOfIssue(input.issueId);
  if (!squad) return;
  const { startAssignedRun, hasOpenRun } = await import("@/lib/agent-delegation");
  if (await hasOpenRun(input.issueId, squad.leader.agentId)) return;
  await event(input.issueId, "squad_reply", { squadId: squad.id, leader: squad.leader.name }, squad.leader.name);
  // Verify the original assigner is still an active member with project access; otherwise run under the replier.
  const assigner = (sqlite().prepare("SELECT actor_id FROM events WHERE issue_id = ? AND type = 'squad_assigned' AND actor_id IS NOT NULL ORDER BY created_at DESC LIMIT 1").get(input.issueId) as { actor_id: string } | undefined)?.actor_id;
  let runUserId = input.actorUserId;
  if (assigner && roleIn(input.workspaceId, assigner)) {
    const issueProj = (sqlite().prepare("SELECT project_id AS projectId FROM issues WHERE id = ?").get(input.issueId) as { projectId: string } | undefined)?.projectId;
    const { getProjectAccess } = await import("@/lib/issues");
    if (issueProj && (await getProjectAccess(input.workspaceId, issueProj, assigner)).canEditWork) {
      runUserId = assigner;
    }
  }
  await startAssignedRun({ workspaceId: input.workspaceId, issueId: input.issueId, userId: runUserId, agentId: squad.leader.agentId, assign: false, note: `${userName(input.actorUserId)} replied on the task. Read the latest comment and decide what happens next.` });
}

/**
 * A person left the workspace or an agent was deleted: they leave every squad there. A leader
 * cannot be deleted while it leads; pick another leader first.
 */
export function dropFromSquads(db: Database.Database, workspaceId: string, userId: string): void {
  db.prepare("DELETE FROM squad_members WHERE user_id = ? AND squad_id IN (SELECT id FROM squads WHERE workspace_id = ?)").run(userId, workspaceId);
}

export function squadLedBy(workspaceId: string, agentId: string): string | null {
  return (sqlite().prepare("SELECT name FROM squads WHERE workspace_id = ? AND leader_agent_id = ? LIMIT 1").get(workspaceId, agentId) as { name: string } | undefined)?.name ?? null;
}

