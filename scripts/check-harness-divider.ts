/**
 * H11: when a turn runs on another harness than the last reply, the chat shows a divider that
 * says who answers, which account it spends and how much of the conversation it was sent.
 *  - replies record their harness; the latest one is what the next turn compares against;
 *  - the divider rides on the user message that started the switched turn and reads back;
 *  - before the turn, the preview says whether the harness continues its own session (and how
 *    many messages it missed) or starts a new one;
 *  - the account rule: Claude Code and Pi always use an API, an "endpoint-…" model is an API,
 *    Codex, WorkBuddy and Antigravity otherwise use their own sign-in;
 *  - the chat route writes the divider in the API, server and local branches.
 * Run: npx tsx scripts/check-harness-divider.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-harness-divider-"));
process.env.TACOS_SEED_DEMO = "0";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { agentThreads, projects, users, workspaces, workspaceMembers } = await import("../src/db/schema");
  const threads = await import("../src/lib/agent-threads");
  const { harnessAccount } = await import("../src/lib/org/harness-labels");
  const db = getDb();
  const now = new Date().toISOString();
  await db.insert(users).values({ id: "u1", username: "u1", displayName: "Uma", passwordHash: "x", createdAt: now } as never);
  await db.insert(workspaces).values({ id: "w1", name: "Div", key: "DIV", createdBy: "u1", createdAt: now } as never);
  await db.insert(workspaceMembers).values({ workspaceId: "w1", userId: "u1", role: "admin", createdAt: now } as never);
  await db.insert(projects).values({ id: "p1", workspaceId: "w1", key: "DIV", name: "One", createdBy: "u1", createdAt: now, updatedAt: now } as never);
  await db.insert(agentThreads).values({ id: "t1", workspaceId: "w1", projectId: "p1", title: "one", engine: "codex", visibility: "private", createdBy: "u1", createdAt: now, updatedAt: now } as never);

  // 1. Replies record their harness; the latest one counts.
  assert((await threads.lastReplyEngine("t1")) === null, "no reply yet");
  await threads.appendAgentMessage({ threadId: "t1", role: "user", content: "Word is KESTREL-7", authorId: "u1" });
  const a1 = await threads.appendAgentMessage({ threadId: "t1", role: "assistant", content: "", engine: "codex" });
  await threads.updateAgentMessage(a1, "Noted.");
  assert((await threads.lastReplyEngine("t1")) === "codex", "the reply records Codex");

  // 2. Before the next turn on Claude Code: no session of its own yet, so a new one.
  const fresh = await threads.previewHarnessSwitch("w1", "u1", "t1", "claude");
  assert(fresh.answering === "claude", "on this computer the chosen harness answers");
  assert(!fresh.resumed && fresh.missed === 0 && fresh.messages === 2, `a harness without a session starts a new one (${JSON.stringify(fresh)})`);

  // 3. The switched turn: the divider rides on its user message and reads back in order.
  const u2 = await threads.appendAgentMessage({ threadId: "t1", role: "user", content: "What is the word?", authorId: "u1" });
  const a2 = await threads.appendAgentMessage({ threadId: "t1", role: "assistant", content: "", engine: "claude" });
  await threads.updateAgentMessage(a2, "KESTREL-7.");
  await threads.setHarnessNote(u2, { engine: "claude", label: "Claude Code", account: "api", sent: 2, resumed: false, summary: false });
  const detail = await threads.getAgentThread("w1", "u1", "t1");
  const notes = detail.messages.filter((message) => message.harnessNote);
  assert(notes.length === 1 && notes[0].id === u2 && notes[0].harnessNote?.sent === 2 && notes[0].harnessNote.label === "Claude Code", "the divider reads back on the switched turn's message");
  assert(detail.messages.filter((message) => message.role === "assistant").map((message) => message.engine).join() === "codex,claude", "each reply keeps its harness");
  assert((await threads.lastReplyEngine("t1")) === "claude", "the latest reply is now Claude Code's");

  // 4. Back to Codex with a session that saw up to its first reply: it resumes and gets what it missed.
  await threads.saveHarnessSession("t1", "codex", "codex-thread-1");
  await threads.markHarnessSessionThrough("t1", "codex", { sessionId: "codex-thread-1", throughId: a1, contextDigest: "", scope: "u1" });
  const back = await threads.previewHarnessSwitch("w1", "u1", "t1", "codex");
  assert(back.resumed && back.missed === 2, `Codex resumes and gets the two messages it missed (${JSON.stringify(back)})`);
  const stranger = await threads.previewHarnessSwitch("w1", "u1", "t1", "opencode");
  assert(!stranger.resumed, "another harness without a session starts a new one");

  // 5. The account each turn spends.
  assert(harnessAccount("claude", "claude-sonnet-5-5") === "api" && harnessAccount("pi", "") === "api", "Claude Code and Pi always use an API");
  assert(harnessAccount("codex", "") === "sign-in" && harnessAccount("codex", "endpoint-aa11/gpt-6") === "api", "Codex uses the sign-in unless an API model is picked");
  assert(harnessAccount("agy", "") === "sign-in" && harnessAccount("codebuddy", "") === "sign-in", "WorkBuddy and Antigravity use their sign-in");
  assert(harnessAccount("opencode", "") === "own" && harnessAccount("api", "") === "api", "OpenCode runs on its own setup; the built-in agent on an API");

  // 6. The route writes the divider wherever a turn runs.
  const route = fs.readFileSync(new URL("../src/app/api/ai/chat/route.ts", import.meta.url), "utf8");
  assert((route.match(/await noteSwitch\(/g) ?? []).length === 3, "API, server and local turns each write the divider");
  assert(route.includes('engine: answering') && route.includes("lastReplyEngine(threadId)"), "the reply records who answered, compared with the last reply");
  for (const file of ["src/lib/agent-delegation.ts", "src/lib/agent-handoff.ts", "src/lib/org/proactive.ts"]) {
    const src = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert(/role: "assistant", content: "", engine: /.test(src), `${file} records the harness on its replies`);
  }

  console.log("check-harness-divider: pass (replies record their harness, divider on the switched turn, resume preview, account rule, three route branches)");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
