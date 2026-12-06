// Agent org item 3: a personal agent is a member owned by its person. A colleague's @ of it
// starts no run and notifies the owner; the owner's own @ notifies nobody.
// Run: npx tsx scripts/check-personal-agent-mentions.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-personal-mentions-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { agentRuns, notifications, projects, users, workspaceAgents, workspaceMembers } = await import("../src/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const lib = await import("../src/lib/issues");
  const pages = await import("../src/lib/pages");
  const agents = await import("../src/lib/workspace-agents");
  const { mentionText } = await import("../src/lib/mentions");
  const db = getDb();

  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [ownerRow] = await db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.role, "admin")))
    .limit(1);
  const [owner] = await db.select().from(users).where(eq(users.id, ownerRow.id));
  const now = new Date().toISOString();
  const colleagueId = crypto.randomUUID();
  await db.insert(users).values({ id: colleagueId, username: "colleague", displayName: "Colleague", passwordHash: "", createdAt: now });
  await db.insert(workspaceMembers).values({ workspaceId: ws, userId: colleagueId, role: "member", createdAt: now });
  await lib.setMembersSeeAllTasks(ws, true);

  const personal = await agents.ensurePersonalAgent(ws, owner.id);
  const [agentRow] = await db.select().from(workspaceAgents).where(eq(workspaceAgents.id, personal.id));
  assert(agentRow.userId && agentRow.createdBy === owner.id, "personal agent is a member owned by its person");
  const [agentUser] = await db.select().from(users).where(eq(users.id, agentRow.userId!));
  const at = mentionText(agentUser.username);

  const colleague = { kind: "user" as const, userId: colleagueId, displayName: "Colleague" };
  const ownerActor = { kind: "user" as const, userId: owner.id, displayName: owner.displayName };
  const { issue } = await lib.createIssue(ws, { title: "Mention target", project: project.key }, ownerActor);
  const runsBefore = (await db.select().from(agentRuns)).length;
  const forOwner = async () =>
    db.select().from(notifications).where(and(eq(notifications.userId, owner.id), eq(notifications.type, "mentioned")));

  // A colleague's @ goes to the owner, with the agent named; no run, nothing for the agent user.
  await lib.addComment(ws, issue.id, `${at} can you look at this?`, colleague);
  const sent = await forOwner();
  assert(sent.length === 1, `owner must get one mention notice, got ${sent.length}`);
  const data = JSON.parse(sent[0].data ?? "{}") as { agentName?: string; actorName?: string };
  assert(data.agentName === personal.name && data.actorName === "Colleague", "notice names the agent and who mentioned it");
  assert((await db.select().from(notifications).where(eq(notifications.userId, agentUser.id))).length === 0, "agent user gets nothing");
  assert((await db.select().from(agentRuns)).length === runsBefore, "a mention must not start a run");

  // The colleague mentioning both the owner and the agent: still one notice.
  await lib.addComment(ws, issue.id, `@${owner.username} ${at} both`, colleague);
  assert((await forOwner()).length === 2, "owner + agent in one comment gives one notice");

  // The owner mentioning their own agent: no notice.
  await lib.addComment(ws, issue.id, `${at} note to self`, ownerActor);
  assert((await forOwner()).length === 2, "the owner's own @ must not notify");

  // A shared document: the colleague's @ of the agent reaches the owner as doc_mentioned.
  const page = await pages.createPage(ws, colleagueId, { title: "Shared notes", doc: "" });
  await db.$client.prepare("UPDATE pages SET shared = 1 WHERE id = ?").run(page.id);
  await pages.updatePage(ws, page.id, colleagueId, { doc: `ask ${at}` });
  const docNotes = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, owner.id), eq(notifications.type, "doc_mentioned")));
  assert(docNotes.length === 1, `owner must get one document mention notice, got ${docNotes.length}`);

  console.log("check-personal-agent-mentions: pass (owner notice, no run, no agent notice, dedupe, self @, document)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
