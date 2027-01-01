/**
 * End-to-end regression suite for v3.1.25:
 * - Document visibility clarity & default agentReadable = true
 * - Human & Agent read receipts (`page_reads`), deduplicated repeat reads, visible to all authorized readers
 * - Outsider & revoked-access rejection on `listPageReads`
 * - `setPageAgentReadable(..., false)` fail-closed across agent tools (`list_docs`, `get_doc`, `edit_doc`, `search_workspace`) and MCP (`list_pages`, `get_page`)
 *
 * Run: npx tsx scripts/check-doc-visibility-reads-v3125.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-v3125-"));
process.env.TACOS_DATA_DIR = tmpRoot;
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SECRET = "test-secret-v3125-doc-reads";

async function expectStatus(fn: () => Promise<unknown>, expected: number, label: string) {
  let err: unknown = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${label}: expected error with status ${expected}, but succeeded`);
  const actual = (err as { status?: number }).status;
  assert.equal(actual, expected, `${label}: expected status ${expected}, got ${String(actual)} (${String(err)})`);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const schema = await import("../src/db/schema");
  const issues = await import("../src/lib/issues");
  const pages = await import("../src/lib/pages");
  const { executeAgentTool } = await import("../src/lib/agent-tools");
  const { createMcpServer } = await import("../mcp/create-server");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

  const db = getDb();
  const now = new Date().toISOString();

  for (const u of [
    { id: "u-alice", username: "alice", displayName: "Alice" },
    { id: "u-bob", username: "bob", displayName: "Bob" },
    { id: "u-charlie", username: "charlie", displayName: "Charlie" },
  ]) {
    await db.insert(schema.users).values({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      passwordHash: "x",
      createdAt: now,
    });
  }

  const ws = await issues.createWorkspace({ name: "Doc Test WS", key: "DOC", adminUserId: "u-alice" });
  await issues.joinWorkspace({ code: ws.joinCode, userId: "u-bob" });
  await issues.joinWorkspace({ code: ws.joinCode, userId: "u-charlie" });
  // Restrict project visibility to project members only so non-project member Charlie cannot see Alpha docs
  db.$client.prepare("UPDATE workspaces SET members_see_all_tasks = 0 WHERE id = ?").run(ws.id);
  const proj = await issues.createProject({
    workspaceId: ws.id,
    name: "Alpha",
    key: "ALP",
    createdBy: "u-alice",
  });
  await db.insert(schema.projectMembers).values({
    projectId: proj.id,
    userId: "u-bob",
    createdAt: now,
  });

  // 1. Project doc defaults: shared=true, agentReadable=true
  const doc = await pages.createPage(ws.id, "u-alice", {
    title: "Roadmap",
    doc: "Secret milestone alpha-v3125",
    projectId: proj.id,
  });
  assert.equal(doc.shared, true, "project doc defaults to shared");
  assert.equal(doc.agentReadable, true, "doc defaults to agentReadable=true");

  // 2. Human read receipts (Alice + Bob) & repeat-read deduplication
  await pages.recordPageRead({ workspaceId: ws.id, pageId: doc.id, viewerId: "u-alice", viewerKind: "person" });
  await pages.recordPageRead({ workspaceId: ws.id, pageId: doc.id, viewerId: "u-bob", viewerKind: "person" });
  await pages.recordPageRead({ workspaceId: ws.id, pageId: doc.id, viewerId: "u-bob", viewerKind: "person" });

  // 3. Agent read receipt via executeAgentTool("get_doc")
  const agentCtx = {
    workspaceId: ws.id,
    projectId: proj.id,
    projectKey: proj.key,
    userId: "u-alice",
  };
  const getDocRes = await executeAgentTool(agentCtx, "get_doc", { id: doc.id });
  assert.ok(!getDocRes.isError && getDocRes.text.includes("alpha-v3125"), "agent reads doc when agentReadable=true");

  // 4. Agent read receipt via MCP get_page
  const server = createMcpServer({
    workspaceId: ws.id,
    actor: { kind: "key", label: "api:test", via: "mcp" },
    readOnly: false,
    allowedProjectIds: null,
    toolFilter: null,
    viewerId: "u-bob",
    userId: "u-bob",
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: "v3125-check", version: "0.0.0" });
  await client.connect(ct);
  const mcpGet = (await client.callTool({ name: "get_page", arguments: { id: doc.id } })) as { isError?: boolean };
  assert.ok(!mcpGet.isError, "MCP get_page works when agentReadable=true");
  await new Promise((r) => setTimeout(r, 80));

  // 5. All authorized readers (including Bob) can view read receipts (2 humans + 2 agents)
  const readsByBob = await pages.listPageReads(ws.id, doc.id, "u-bob");
  assert.equal(readsByBob.length, 4, `expected 4 read receipts, got ${readsByBob.length}: ${JSON.stringify(readsByBob)}`);
  const bobReceipt = readsByBob.find((r) => r.viewerKind === "person" && r.viewerId === "u-bob");
  assert.equal(bobReceipt?.readCount, 2, "repeat human reads increment readCount without duplicate rows");
  const personalAgentReceipt = readsByBob.find((r) => r.viewerKind === "agent" && r.viewerId === "personal:u-alice");
  assert.equal(personalAgentReceipt?.ownerName, "Alice", "personal agent read carries ownerName");
  const mcpAgentReceipt = readsByBob.find((r) => r.viewerKind === "agent" && r.viewerId === "mcp:u-bob");
  assert.equal(mcpAgentReceipt?.ownerName, "Bob", "MCP agent read carries ownerName");

  // 6. Non-project member Charlie cannot record or list page reads
  await pages.recordPageRead({ workspaceId: ws.id, pageId: doc.id, viewerId: "u-charlie", viewerKind: "person" });
  assert.equal((await pages.listPageReads(ws.id, doc.id, "u-bob")).length, 4, "unauthorized person read is ignored");
  await expectStatus(() => pages.listPageReads(ws.id, doc.id, "u-charlie"), 404, "outsider listPageReads");

  // 7. Non-owner Bob cannot toggle agentReadable
  await expectStatus(() => pages.setPageAgentReadable(ws.id, doc.id, "u-bob", false), 403, "non-owner setPageAgentReadable");

  // 8. Owner Alice disables agentReadable -> ALL agent tools & MCP fail closed; humans unaffected
  await pages.setPageAgentReadable(ws.id, doc.id, "u-alice", false);
  const bobPage = await pages.getPage(ws.id, doc.id, "u-bob");
  assert.equal(bobPage?.agentReadable, false, "human reader still opens doc after agentReadable=false");

  const listDocsBlocked = await executeAgentTool(agentCtx, "list_docs", {});
  assert.ok(!listDocsBlocked.text.includes(doc.id), "list_docs hides blocked doc");

  let getDocErr = false;
  try {
    await executeAgentTool(agentCtx, "get_doc", { id: doc.id });
  } catch {
    getDocErr = true;
  }
  assert.ok(getDocErr, "get_doc rejects blocked doc");

  let editDocErr = false;
  try {
    await executeAgentTool(agentCtx, "edit_doc", { id: doc.id, markdown: "hacked" });
  } catch {
    editDocErr = true;
  }
  assert.ok(editDocErr, "edit_doc rejects blocked doc");

  const searchBlocked = await executeAgentTool(agentCtx, "search_workspace", { query: "alpha-v3125" });
  assert.ok(!searchBlocked.text.includes(doc.id), "search_workspace excludes blocked doc");

  const mcpListBlocked = await client.callTool({ name: "list_pages", arguments: {} });
  assert.ok(!JSON.stringify(mcpListBlocked).includes(doc.id), "MCP list_pages hides blocked doc");

  const mcpGetBlocked = (await client.callTool({ name: "get_page", arguments: { id: doc.id } })) as { isError?: boolean };
  assert.equal(mcpGetBlocked.isError, true, "MCP get_page rejects blocked doc");

  // 9. Owner Alice switches doc to private -> Bob immediately loses listPageReads too
  await pages.setPageShared(ws.id, doc.id, "u-alice", false);
  await expectStatus(() => pages.listPageReads(ws.id, doc.id, "u-bob"), 404, "private doc blocks Bob listPageReads");

  // 10. Child page inherits agentReadable=false from parent
  const child = await pages.createPage(ws.id, "u-alice", { title: "Child Secret", parentId: doc.id });
  assert.equal(child.agentReadable, false, "child page inherits agentReadable=false");

  console.log("check-doc-visibility-reads-v3125: ALL PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
