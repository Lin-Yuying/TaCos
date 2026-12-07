/**
 * Every tool result goes back into the model's context, so none may grow without bound:
 *  - get_doc and get_overview read long text in pages and say where to read on;
 *  - list_tasks says how many match, clips long descriptions and hands back a cursor;
 *  - get_task keeps the latest comments and says how many earlier ones there are;
 *  - any result past MAX_TOOL_RESULT is cut with a note on how to narrow it.
 * Run: npx tsx scripts/check-tool-result-cap.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-tool-cap-"));

async function main() {
  const { getDb } = await import("../src/db/client");
  const { users, workspaces, workspaceMembers, projects } = await import("../src/db/schema");
  const pagesLib = await import("../src/lib/pages");
  const { createIssue, addComment } = await import("../src/lib/issues");
  const { executeAgentTool, capToolResult, MAX_TOOL_RESULT, TEXT_PAGE } = await import("../src/lib/agent-tools");
  const db = getDb();
  const at = new Date().toISOString();
  const ws = "w1";
  await db.insert(workspaces).values({ id: ws, name: "W", key: "TW", createdBy: "ann", createdAt: at } as never);
  await db.insert(users).values({ id: "ann", username: "ann", displayName: "ann", passwordHash: "x", createdAt: at } as never);
  await db.insert(workspaceMembers).values({ workspaceId: ws, userId: "ann", role: "admin", createdAt: at } as never);
  await db.insert(projects).values({ id: "p1", workspaceId: ws, key: "P1", name: "p1", createdBy: "ann", createdAt: at, updatedAt: at } as never);
  const ann = { kind: "user" as const, userId: "ann", displayName: "ann" };
  const ctx = { workspaceId: ws, projectId: "p1", projectKey: "P1", userId: "ann" };
  const run = async (name: string, args: object) => (await executeAgentTool(ctx, name, args)).text;

  // 1. A long document comes in pages that join back to the whole text.
  const doc = Array.from({ length: 4000 }, (_, i) => `Line ${i} of the long document.`).join("\n");
  const page = await pagesLib.createPage(ws, "ann", { projectId: "p1", title: "Long" });
  await pagesLib.updatePage(ws, page.id, "ann", { doc });
  let joined = "";
  let offset: number | undefined = 0;
  let calls = 0;
  while (offset !== undefined) {
    const text = await run("get_doc", { id: page.id, offset });
    assert(text.length <= MAX_TOOL_RESULT, `a page fits under the cap (${text.length})`);
    const body = JSON.parse(text) as { markdown: string; characters: number; nextOffset?: number; note?: string };
    assert(body.characters === doc.length, "every page says how long the whole document is");
    assert(body.markdown.length <= TEXT_PAGE, "a page holds at most TEXT_PAGE characters");
    if (body.nextOffset !== undefined) assert(body.note?.includes(`offset ${body.nextOffset}`), "a page says where to read on");
    joined += body.markdown;
    offset = body.nextOffset;
    calls += 1;
  }
  assert(joined === doc && calls === Math.ceil(doc.length / TEXT_PAGE), `the pages join back to the document (${calls} calls)`);
  const short = JSON.parse(await run("get_doc", { id: page.id, offset: doc.length - 10 })) as { markdown: string; nextOffset?: number };
  assert(short.markdown === doc.slice(-10) && short.nextOffset === undefined, "the last page has no nextOffset");

  // 2. The Overview pages the same way.
  const { updateProject } = await import("../src/lib/issues");
  await updateProject(ws, "p1", { doc: doc.slice(0, 40_000) }, "ann");
  const overview = JSON.parse(await run("get_overview", {})) as { overview: string; nextOffset?: number };
  assert(overview.overview.length === TEXT_PAGE && overview.nextOffset === TEXT_PAGE, "the Overview reads in pages too");

  // 3. list_tasks: total, clipped descriptions, a cursor that reaches the rest.
  const long = "x".repeat(2000);
  for (let i = 0; i < 7; i += 1) {
    await createIssue(ws, { title: `Task ${i}`, description: long, project: "P1" }, ann);
  }
  const first = JSON.parse(await run("list_tasks", { limit: 5 })) as { total: number; count: number; tasks: { identifier: string; description?: string }[]; nextCursor?: string };
  assert(first.total === 7 && first.count === 5 && first.nextCursor, `the first page says how many match (${JSON.stringify({ total: first.total, count: first.count })})`);
  assert(first.tasks.every((task) => (task.description?.length ?? 0) < 400 && task.description?.includes("get_task")), "list descriptions are clipped with a pointer to get_task");
  const second = JSON.parse(await run("list_tasks", { limit: 5, cursor: first.nextCursor })) as { count: number; tasks: { identifier: string }[]; nextCursor?: string };
  const seen = new Set([...first.tasks, ...second.tasks].map((task) => task.identifier));
  assert(second.count === 2 && !second.nextCursor && seen.size === 7, "the cursor reaches the rest, once each");

  // 4. get_task keeps the latest 30 comments.
  const target = first.tasks[0].identifier;
  for (let i = 0; i < 33; i += 1) await addComment(ws, target, `Comment ${i}`, ann);
  const task = JSON.parse(await run("get_task", { id: target })) as { description: string; earlierComments?: number; comments: { body: string }[] };
  assert(task.description === long, "get_task returns the whole description");
  assert(task.earlierComments === 3 && task.comments.length === 30 && task.comments.at(-1)?.body === "Comment 32", `get_task keeps the latest comments (${task.earlierComments})`);

  // 5. The last guard cuts anything else and says how to narrow it.
  const cut = capToolResult("y".repeat(MAX_TOOL_RESULT + 500));
  assert(cut.startsWith("y".repeat(MAX_TOOL_RESULT)) && cut.length < MAX_TOOL_RESULT + 300 && cut.includes("Narrow the request"), "an oversized result is cut with a note");
  assert(capToolResult("small") === "small", "a small result is untouched");

  console.log(`check-tool-result-cap: pass (doc and Overview pages of ${TEXT_PAGE}, list_tasks total and cursor, latest 30 comments, cap ${MAX_TOOL_RESULT})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
