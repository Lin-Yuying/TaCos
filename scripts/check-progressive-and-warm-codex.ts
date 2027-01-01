/**
 * Regression checks for:
 *  1. Progressive 2-tier MCP tool loading (GET/POST /api/agent/tools)
 *  2. call_tool approval & delete-confirm parity
 *  3. Warm codex app-server session pool (PID reuse, dynamic grant file, eviction on abort)
 *  4. Own-API Codex effort flag & composer effort list
 *
 * Run: npx tsx scripts/check-progressive-and-warm-codex.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolApprovalCard } from "../src/lib/agent-sessions";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-prog-warm-"));
process.env.TACOS_DATA_DIR = path.join(root, "data");
process.env.TACOS_SEED_DEMO = "1";
delete process.env.TACOS_CODEX_FIXTURE;
process.env.TACOS_CODEX_POOL = "1";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  const { AGENT_TOOLS, listProgressiveAgentTools } = await import("../src/lib/agent-tools");
  const { GET, POST } = await import("../src/app/api/agent/tools/route");
  const {
    answerAgentApproval,
    issueAgentToolGrant,
    subscribeToolApprovals,
  } = await import("../src/lib/agent-sessions");
  const { openCodexTurn } = await import("../src/lib/harness/adapters/codex-turn");
  const { closeAllWarmCodex, warmCodexPoolSize } = await import("../src/lib/harness/adapters/codex-pool");
  const { clearHarnessDetectCache } = await import("../src/lib/harness/detect-bin");
  const { listComposerModels } = await import("../src/lib/harness/models");

  // 1. Progressive GET /api/agent/tools sizes & counts
  const fullBytes = Buffer.byteLength(JSON.stringify(AGENT_TOOLS));
  const unboundGrant = issueAgentToolGrant({
    threadId: "t-unbound",
    workspaceId: "w1",
    projectId: "",
    projectKey: "",
    userId: "u1",
    approval: "ask",
    autoApproveTools: [],
    neverAutoApproveTools: ["delete_task"],
  });
  const boundGrant = issueAgentToolGrant({
    threadId: "t-bound",
    workspaceId: "w1",
    projectId: "p1",
    projectKey: "PRJ",
    userId: "u1",
    approval: "full",
    autoApproveTools: AGENT_TOOLS.map((t) => t.name),
    neverAutoApproveTools: ["delete_task"],
  });
  boundGrant.autoApproveTurn = true;

  const unboundRes = await GET(
    new Request("http://local/api/agent/tools", {
      headers: { authorization: `Bearer ${unboundGrant.token}` },
    })
  );
  const unboundJson = (await unboundRes.json()) as { tools: Array<{ name: string }> };
  const unboundBytes = Buffer.byteLength(JSON.stringify(unboundJson.tools));
  assert(unboundJson.tools.length === 11, `expected 11 unbound progressive tools, got ${unboundJson.tools.length}`);
  assert(
    unboundJson.tools.some((t) => t.name === "list_docs") &&
      unboundJson.tools.some((t) => t.name === "get_doc") &&
      unboundJson.tools.some((t) => t.name === "list_inbox") &&
      unboundJson.tools.some((t) => t.name === "list_activity") &&
      unboundJson.tools.some((t) => t.name === "get_project_brief"),
    "unbound progressive tools must expose high-frequency core read tools directly"
  );
  assert(unboundBytes < 8_500, `unbound progressive tools too large: ${unboundBytes} bytes`);

  const boundRes = await GET(
    new Request("http://local/api/agent/tools", {
      headers: { authorization: `Bearer ${boundGrant.token}` },
    })
  );
  const boundJson = (await boundRes.json()) as { tools: Array<{ name: string }> };
  const boundBytes = Buffer.byteLength(JSON.stringify(boundJson.tools));
  assert(boundJson.tools.length === 14, `expected 14 bound progressive tools, got ${boundJson.tools.length}`);
  assert(boundBytes < 11_500, `bound progressive tools too large: ${boundBytes} bytes`);
  assert(boundBytes < fullBytes * 0.4, `expected >60% schema reduction (${boundBytes} vs ${fullBytes})`);
  const roTools = listProgressiveAgentTools({ hasProject: true, readOnly: true });
  const roDiscover = roTools.find((t) => t.name === "discover_tools");
  assert(
    roDiscover && !roDiscover.description.includes("delete_task") && !roDiscover.description.includes("create_tasks"),
    "readOnly discover_tools description must not expose write/delete tool names"
  );

  // 2. discover_tools returns targeted schemas
  const discoverRes = await POST(
    new Request("http://local/api/agent/tools", {
      method: "POST",
      headers: { authorization: `Bearer ${boundGrant.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "discover_tools", arguments: { category: "board" } }),
    })
  );
  const discoverBody = (await discoverRes.json()) as { content: Array<{ text: string }> };
  const discovered = JSON.parse(discoverBody.content[0].text) as { tools: Array<{ name: string; inputSchema?: unknown }> };
  assert(
    discovered.tools.some((t) => t.name === "post_board_message" && Boolean(t.inputSchema)),
    "discover_tools(board) must include post_board_message with inputSchema"
  );

  // 2b. discover_tools({ category: "all" }) returns a compact catalog that never truncates mid-JSON
  const discoverAllRes = await POST(
    new Request("http://local/api/agent/tools", {
      method: "POST",
      headers: { authorization: `Bearer ${boundGrant.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "discover_tools", arguments: { category: "all" } }),
    })
  );
  const discoverAllBody = (await discoverAllRes.json()) as { content: Array<{ text: string }> };
  const rawAll = discoverAllBody.content[0].text;
  assert(!rawAll.includes("[Result cut at"), "discover_tools(all) must never truncate");
  const parsedAll = JSON.parse(rawAll) as { count: number; tools: Array<{ name: string; inputSchema?: unknown }> };
  assert(parsedAll.count >= 35, `expected full compact catalog, got ${parsedAll.count}`);
  assert(parsedAll.tools.every((t) => !t.inputSchema), "discover_tools(all) stays compact without full inputSchemas");

  // 3. call_tool preserves H-P5-26 delete confirmation card even on approval="full" + autoApproveTurn
  const cards: ToolApprovalCard[] = [];
  const unsub = subscribeToolApprovals(boundGrant.threadId, (card) => {
    cards.push(card);
    setTimeout(() => answerAgentApproval(card.requestId, "decline"), 10);
  });
  try {
    const deleteRes = await POST(
      new Request("http://local/api/agent/tools", {
        method: "POST",
        headers: { authorization: `Bearer ${boundGrant.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          name: "call_tool",
          arguments: { name: "delete_task", arguments: { id: "PRJ-1", workspace: "W1" } },
        }),
      })
    );
    const deleteBody = (await deleteRes.json()) as { isError?: boolean; content: Array<{ text: string }> };
    assert(cards.length === 1 && cards[0].tool === "tacos.delete_task", `expected tacos.delete_task card, got ${JSON.stringify(cards)}`);
    assert(deleteBody.isError && deleteBody.content[0].text.includes("denied"), "declined call_tool delete_task must fail");
  } finally {
    unsub();
  }

  // 4. Own-API Codex composer models expose effort levels with defaultEffort="medium"
  const modelsMap = await listComposerModels(["codex"], {
    endpoints: [{ id: "ep-1", label: "TestGW", baseUrl: "https://example.com/v1", envVar: "K", models: ["gpt-test"], anthropic: false }],
    signedIn: [],
  });
  const codexOwnModel = modelsMap.codex?.[0];
  assert(codexOwnModel?.defaultEffort === "medium", `expected defaultEffort=medium, got ${codexOwnModel?.defaultEffort}`);
  assert((codexOwnModel?.efforts.length ?? 0) >= 5, `expected effort options on own Codex model, got ${codexOwnModel?.efforts.length}`);
  assert(listProgressiveAgentTools({ hasProject: false, readOnly: true }).some((t) => t.name === "suggest"), "proactive readOnly progressive list includes suggest");

  // 5. Warm codex app-server pool: PID reuse across turns + dynamic grant file + abort eviction
  const warmMock = path.join(root, "codex-warm-mock.cjs");
  const spawnLog = path.join(root, "warm-spawns.jsonl");
  fs.writeFileSync(
    warmMock,
    `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
const logPath = process.env.TACOS_WARM_LOG;
fs.appendFileSync(logPath, JSON.stringify({ event: "spawn", pid: process.pid, argv: process.argv.slice(2) }) + "\\n");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "thread/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "warm-native-1" } } });
  } else if (msg.method === "turn/start") {
    const grantPath = require("node:path").join(process.cwd(), ".tacos-mcp-grant.json");
    const grant = fs.existsSync(grantPath) ? JSON.parse(fs.readFileSync(grantPath, "utf8")) : null;
    fs.appendFileSync(logPath, JSON.stringify({ event: "turn", pid: process.pid, id: msg.id, token: grant?.token ?? null }) + "\\n");
    const text = msg.params?.input?.[0]?.text || "";
    if (text.includes("HOLD_ABORT")) {
      send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: msg.params.threadId, turn: { id: "t-hold" } } });
      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { itemId: "m-hold", delta: "partial" } });
      return;
    }
    send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: msg.params.threadId, turn: { id: "t-" + msg.id } } });
    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { itemId: "m-" + msg.id, delta: "pid=" + process.pid } });
    send({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "completed", items: [] } } });
  }
});
`,
    { mode: 0o755 }
  );
  process.env.TACOS_CODEX_BIN = warmMock;
  process.env.TACOS_WARM_LOG = spawnLog;
  clearHarnessDetectCache();

  const cwd = path.join(root, "thread-cwd");
  fs.mkdirSync(cwd, { recursive: true });
  const baseInput = {
    sessionId: "warm-session-1",
    cwd,
    model: "ep-1/gpt-test",
    effort: null,
    approval: "ask" as const,
    isTurnApproved: () => false,
    waitForApproval: async () => "deny" as const,
    timeoutMs: 5_000,
    keys: {
      endpoints: [{ id: "ep-1", label: "TestGW", baseUrl: "https://example.com/v1", envVar: "TACOS_MODEL_KEY_1", models: ["gpt-test"], anthropic: false }],
      env: { TACOS_MODEL_KEY_1: "test-key" },
    },
  };

  // Turn 1: cold start
  let nativeId = "";
  let reply1 = "";
  for await (const ev of openCodexTurn({
    ...baseInput,
    prompt: { system: "sys", body: "turn 1" },
    nativeSessionId: null,
    mcp: { command: process.execPath, args: ["noop"], env: { TACOS_AGENT_URL: "http://127.0.0.1:1", TACOS_AGENT_TOKEN: "tok-1" } },
  })) {
    if (ev.type === "session") nativeId = ev.id;
    if (ev.type === "delta") reply1 += ev.text;
  }
  assert(nativeId === "warm-native-1", `expected nativeId warm-native-1, got ${nativeId}`);
  assert(warmCodexPoolSize() === 1, `expected warm pool size 1, got ${warmCodexPoolSize()}`);

  // Turn 2: warm hit on same sessionId + nativeSessionId
  const t2Start = Date.now();
  let t2SentMs = -1;
  let reply2 = "";
  for await (const ev of openCodexTurn({
    ...baseInput,
    prompt: { system: "sys", body: "turn 2", resumeBody: "turn 2" },
    nativeSessionId: nativeId,
    mcp: { command: process.execPath, args: ["noop"], env: { TACOS_AGENT_URL: "http://127.0.0.1:1", TACOS_AGENT_TOKEN: "tok-2" } },
    markCodexPhase: (phase) => {
      if (phase === "turn_sent") t2SentMs = Date.now() - t2Start;
    },
  })) {
    if (ev.type === "delta") reply2 += ev.text;
  }
  assert(reply1 === reply2, `expected Turn 2 to reuse same PID (${reply1} vs ${reply2})`);
  assert(t2SentMs >= 0 && t2SentMs < 50, `expected warm turn_sent < 50ms, got ${t2SentMs}ms`);

  const entries = fs.readFileSync(spawnLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const spawns = entries.filter((e) => e.event === "spawn");
  const turns = entries.filter((e) => e.event === "turn");
  assert(spawns.length === 1, `expected exactly 1 spawn across 2 turns, got ${spawns.length}`);
  assert(spawns[0].argv.includes('model_reasoning_effort="medium"'), `expected default medium effort for own Codex endpoint: ${JSON.stringify(spawns[0].argv)}`);
  assert(turns[0].token === "tok-1" && turns[1].token === "tok-2", `expected dynamic grant file refresh tok-1 -> tok-2, got ${JSON.stringify(turns)}`);

  // Turn 3: abort evicts the warm process cleanly
  const ac = new AbortController();
  for await (const ev of openCodexTurn({
    ...baseInput,
    prompt: { system: "sys", body: "HOLD_ABORT", resumeBody: "HOLD_ABORT" },
    nativeSessionId: nativeId,
    signal: ac.signal,
    mcp: null,
  })) {
    if (ev.type === "delta") ac.abort();
  }
  assert(warmCodexPoolSize() === 0, `expected abort to evict warm session, size=${warmCodexPoolSize()}`);

  closeAllWarmCodex();
  delete process.env.TACOS_CODEX_BIN;
  clearHarnessDetectCache();
  console.log(
    `check-progressive-and-warm-codex: pass (unbound=${unboundBytes}B bound=${boundBytes}B vs full=${fullBytes}B, warm turn_sent=${t2SentMs}ms, spawns=1/2turns)`
  );
}

main()
  .catch((err) => {
    console.error("check-progressive-and-warm-codex: fail -", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    const { closeAllWarmCodex } = await import("../src/lib/harness/adapters/codex-pool");
    closeAllWarmCodex();
    fs.rmSync(root, { recursive: true, force: true });
  });
