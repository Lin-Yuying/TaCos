// H8: a harness turn that starts a new session gets the thread's stored summary and the
// messages after it. A summary is written only when more than 30 messages follow the last one
// (all but the last 14 are folded), never on a resumed turn, and without a model API the turn
// says how many earlier messages it left out.
// Run: npx tsx scripts/check-harness-history.ts
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-harness-history-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb } = await import("../src/db/client");
  const { agentMessages: messagesTable, agentThreads } = await import("../src/db/schema");
  const { prepareHarnessHistory } = await import("../src/lib/agent-context");
  const { getContextState, saveContextSummary } = await import("../src/lib/agent-threads");
  const { agentMessages, flattenMessages, SUMMARY_HEADING } = await import("../src/lib/ai");
  const db = getDb();
  const now = Date.now();
  const thread = crypto.randomUUID();
  db.insert(agentThreads).values({ id: thread, workspaceId: "w", projectId: "", title: "t", engine: "codex", createdBy: "u", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() } as never).run();
  const ids: string[] = [];
  const add = (count: number) => {
    for (let i = 0; i < count; i++) {
      const id = `m${String(ids.length).padStart(3, "0")}`;
      ids.push(id);
      db.insert(messagesTable).values({ id, threadId: thread, role: ids.length % 2 ? "user" : "assistant", content: `message ${ids.length}`, createdAt: new Date(now + ids.length * 1000).toISOString() } as never).run();
    }
  };
  const window = () => ids.slice(-30).map((id) => ({ id, role: "user" as const, content: id }));

  // 1. Short thread: everything, no summary.
  add(10);
  let got = await prepareHarnessHistory({ threadId: thread, history: window(), userId: "u", summarize: true });
  assert.equal(got.history.length, 10);
  assert.equal(got.summary, "");
  assert.equal(got.omitted, 0);

  // 2. Long thread, no model API: the last 30 and a count of the rest.
  add(30);
  got = await prepareHarnessHistory({ threadId: thread, history: window(), userId: "u", summarize: true });
  assert.equal(got.history.length, 30);
  assert.equal(got.omitted, 10, "the turn says how many earlier messages it left out");
  const flat = flattenMessages(agentMessages({ message: "next", history: got.history, omitted: got.omitted }));
  assert.ok(flat.body.startsWith("(10 earlier messages of this conversation are not included.)"), "the note opens the body");
  assert.ok(!flat.system.includes("earlier messages"), "the brief stays the rules alone");

  // 3. With a model API: all but the last 14 are folded and stored; a resumed turn never folds.
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "SUMMARY OF EARLIER WORK" } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  process.env.TACOS_API_AGENT_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.TACOS_API_AGENT_KEY = "synthetic";
  process.env.TACOS_API_AGENT_MODEL = "m1";
  const resumed = await prepareHarnessHistory({ threadId: thread, history: window(), userId: "u", summarize: false });
  assert.equal((await getContextState(thread)).summary, "", "a resumed turn writes no summary");
  assert.equal(resumed.omitted, 10);
  got = await prepareHarnessHistory({ threadId: thread, history: window(), userId: "u", summarize: true });
  const state = await getContextState(thread);
  assert.ok(state.summary, "with a model API the summary is written");
  {
    assert.equal(got.summary, "SUMMARY OF EARLIER WORK");
    assert.equal(got.history.length, 14, "the last 14 stay as messages");
    assert.equal(state.through, ids[ids.length - 15], "the summary covers everything before them");
    assert.equal(got.omitted, 0);
    const withSummary = flattenMessages(agentMessages({ message: "next", history: got.history, summary: got.summary }));
    assert.ok(withSummary.body.startsWith(SUMMARY_HEADING), "the summary opens the body");
  }

  // 4. A stored summary is reused, unchanged, while 30 or fewer messages follow it.
  await saveContextSummary(thread, "STORED", ids[ids.length - 15]);
  add(10);
  got = await prepareHarnessHistory({ threadId: thread, history: window(), userId: "u", summarize: true });
  assert.equal(got.summary, "STORED", "the summary text stays the same");
  assert.equal(got.history.length, 24, "the messages after the summary are all sent");
  assert.equal((await getContextState(thread)).summary, "STORED", "no new summary is written");
  server.close();
  console.log("check-harness-history: pass");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
