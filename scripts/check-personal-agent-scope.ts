// Agent org item 4: a personal agent sees exactly what its person sees, and its writes show
// as "<person>'s agent" in the task timeline and the activity feed.
// Run: npx tsx scripts/check-personal-agent-scope.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-personal-scope-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { projects, users, workspaceMembers } = await import("../src/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const lib = await import("../src/lib/issues");
  const { executeAgentTool } = await import("../src/lib/agent-tools");
  const { actorName, commentAuthorName } = await import("../src/components/issue-panel/format");
  const { listWorkspaceActivity } = await import("../src/lib/activity");
  const db = getDb();

  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [adminRow] = await db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.role, "admin")))
    .limit(1);
  const [admin] = await db.select().from(users).where(eq(users.id, adminRow.id));
  const now = new Date().toISOString();
  const personId = crypto.randomUUID();
  await db.insert(users).values({ id: personId, username: "rowan", displayName: "Rowan", passwordHash: "", createdAt: now });
  await db.insert(workspaceMembers).values({ workspaceId: ws, userId: personId, role: "member", createdAt: now });
  await lib.setMembersSeeAllTasks(ws, false);
  await lib.addProjectMember(ws, project.id, personId, admin.id);

  const adminActor = { kind: "user" as const, userId: admin.id, displayName: admin.displayName };
  const { issue } = await lib.createIssue(ws, { title: "Scoped task", project: project.key }, adminActor);
  const ctx = { workspaceId: ws, projectId: project.id, projectKey: project.key, userId: personId };

  // 1. Same visibility as the person: readable while a project member, 404 after removal.
  const before = await executeAgentTool(ctx, "get_task", { id: issue.identifier });
  assert(!before.isError && before.text.includes("Scoped task"), "the agent reads what its person can read");
  await lib.removeProjectMember(ws, project.id, personId, admin.id);
  let status = 0;
  try {
    const after = await executeAgentTool(ctx, "get_task", { id: issue.identifier });
    if (after.isError) status = after.text.includes("not found") ? 404 : -1;
  } catch (error) {
    status = (error as { status?: number }).status ?? -1;
  }
  assert(status === 404, `after removal from the project the agent must get 404, got ${status}`);

  // 2. A write by the agent shows as "<person>'s agent".
  await lib.addProjectMember(ws, project.id, personId, admin.id);
  await executeAgentTool(ctx, "add_comment", { workspace: ws, project: project.key, id: issue.identifier, body: "Checked the logs." });
  const detail = await lib.getIssueDetail(ws, issue.id, admin.id);
  const comment = detail!.comments.find((c) => c.body === "Checked the logs.");
  assert(comment && !comment.author && comment.agentOwner === "Rowan", "comment carries the owner name");
  const t = ((key: string, vars?: Record<string, string>) =>
    key.replace(/\{(\w+)\}/g, (_, k: string) => vars?.[k] ?? "")) as Parameters<typeof actorName>[1];
  assert(commentAuthorName(comment, t) === "Rowan's agent", `timeline name, got ${commentAuthorName(comment, t)}`);

  // 3. A rename of the person follows into old rows; the stored label holds the id.
  await db.update(users).set({ displayName: "Rowan Li" }).where(eq(users.id, personId));
  const renamed = (await lib.getIssueDetail(ws, issue.id, admin.id))!.comments.find((c) => c.body === "Checked the logs.");
  assert(renamed?.agentOwner === "Rowan Li", "owner name is read at display time");

  // 4. The workspace activity feed says the same.
  const feed = await listWorkspaceActivity(ws, admin.id, { scope: "all", limit: 50 } as never);
  const items = (Array.isArray(feed) ? feed : (feed as { items: { agentOwner: string | null }[] }).items) as {
    agentOwner: string | null;
  }[];
  assert(items.some((item) => item.agentOwner === "Rowan Li"), "activity feed names the owner");

  // 5. An owner missing on this server falls back to "Agent", never the raw label.
  assert(actorName({ actor: null, agentActor: "personal:gone", agentOwner: null }, t) === "Agent", "fallback name");

  console.log("check-personal-agent-scope: pass (same visibility, 404 after removal, owner's agent in timeline and feed, rename, fallback)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
