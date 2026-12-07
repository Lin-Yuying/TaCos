/**
 * #79 harness v2 seam: native sessions are stored per thread+harness and the adapters use
 * them where supported (Codex thread/resume, OpenCode --session, Claude Code --resume);
 * Pi keeps the documented history-replay fallback. Run: npx tsx scripts/check-agent-session.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-session-"));
process.env.TACOS_SEED_DEMO = "0";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
const read = (rel: string) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

async function main() {
  const { getDb } = await import("../src/db/client");
  const { agentHarnessSessions, agentThreads, projects, users, workspaces } = await import("../src/db/schema");

  const db = getDb();
  const now = new Date().toISOString();
  await db.insert(users).values({ id: "u1", username: "u1", displayName: "Uma", passwordHash: "x", createdAt: now } as never);
  await db.insert(workspaces).values({ id: "w1", name: "Ses", key: "SES", createdBy: "u1", createdAt: now } as never);
  await db.insert(projects).values({ id: "p1", workspaceId: "w1", key: "SES", name: "One", createdBy: "u1", createdAt: now, updatedAt: now } as never);
  await db.insert(agentThreads).values({
    id: "t1",
    workspaceId: "w1",
    projectId: "p1",
    title: "one",
    engine: "codex",
    visibility: "private",
    createdBy: "u1",
    createdAt: now,
    updatedAt: now,
  } as never);

  const { getHarnessSession, saveHarnessSession } = await import("../src/lib/agent-threads");
  assert((await getHarnessSession("t1", "codex")) === null, "no session yet");
  const { markHarnessSessionThrough } = await import("../src/lib/agent-threads");
  await saveHarnessSession("t1", "codex", "thread-abc");
  await saveHarnessSession("t1", "opencode", "ses_123");
  assert((await getHarnessSession("t1", "codex"))?.sessionId === "thread-abc", "codex session stored");
  assert((await getHarnessSession("t1", "opencode"))?.sessionId === "ses_123", "opencode session stored");
  assert((await getHarnessSession("t1", "pi")) === null, "pi has no native session");
  await markHarnessSessionThrough("t1", "codex", { sessionId: "thread-abc", throughId: "msg-9", contextDigest: "d1", scope: "u1" });
  const marked = await getHarnessSession("t1", "codex");
  assert(marked?.throughId === "msg-9" && marked.contextDigest === "d1" && marked.scope === "u1", "a completed turn marks what the session saw");
  await saveHarnessSession("t1", "codex", "thread-abc");
  assert((await getHarnessSession("t1", "codex"))?.throughId === "msg-9", "the same session id keeps its mark");
  await markHarnessSessionThrough("t1", "codex", { sessionId: "stale-id", throughId: "msg-10", contextDigest: "d2", scope: "u1" });
  assert((await getHarnessSession("t1", "codex"))?.throughId === "msg-9", "a mark for another session id is ignored");
  await saveHarnessSession("t1", "codex", "thread-def");
  const fresh = await getHarnessSession("t1", "codex");
  assert(fresh?.sessionId === "thread-def" && fresh.throughId === null && fresh.contextDigest === "", "a new session id clears the mark");
  assert(db.select().from(agentHarnessSessions).all().length === 2, "one row per harness");

  const types = read("src/lib/harness/types.ts");
  assert(types.includes("nativeSessionId?: string | null"), "TurnInput carries a native session");
  assert(types.includes('| { type: "session"; id: string }'), "TurnEvent carries the session id");
  const codex = read("src/lib/harness/adapters/codex-turn.ts");
  assert(codex.includes("thread/resume") && codex.includes("input.nativeSessionId"), "Codex resumes its thread");
  assert(codex.includes("ephemeral: false"), "Codex keeps its thread");
  const opencode = read("src/lib/harness/adapters/opencode-turn.ts");
  assert(opencode.includes('"--session"') && opencode.includes("nativeSessionId"), "OpenCode reuses its session");
  const claude = read("src/lib/harness/adapters/claude-turn.ts");
  assert(claude.includes("nativeSessionId") && claude.includes('"--resume"'), "Claude Code resumes its session");
  const pi = read("src/lib/harness/adapters/pi-turn.ts");
  assert(pi.includes("--no-session"), "Pi keeps the replay fallback");

  const route = read("src/app/api/ai/chat/route.ts");
  assert(route.includes("openTurnSession") && route.includes("nativeSessionId: session?.plan.nativeSessionId"), "the route plans the native session");
  // Server mode saves the session and marks it too (it used to save nothing).
  assert((route.match(/onSession: trackSession/g) ?? []).length === 2 && (route.match(/onComplete: markSession/g) ?? []).length === 2, "local and server turns save and mark the session");
  for (const file of ["src/lib/agent-delegation.ts", "src/lib/agent-handoff.ts"]) {
    const src = read(file);
    assert(src.includes("openTurnSession") && src.includes("session.onSession") && src.includes("session.onComplete"), `${file} saves and marks the session`);
  }
  const runner = read("src/runner/main.ts");
  assert(runner.includes("nativeSessionId: payload.nativeSessionId"), "the runner passes the native session");
  const protocol = read("src/lib/runner/protocol.ts");
  assert(protocol.includes("nativeSessionId?: string | null"), "the runner protocol carries it");

  console.log("check-agent-session: pass");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
