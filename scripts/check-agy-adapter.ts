/**
 * Plan item 14 (decision 20): agy is the sixth built-in harness and runs over ACP.
 * A fake `agy` answers --version, models and acp, so this runs offline:
 *  - starts `agy acp`, sets mode "default" and the chosen model before the prompt;
 *  - the brief goes into .agents/rules/tacos-brief-*.md, the prompt carries only the message;
 *  - agy's prompt for a TaCos tool is answered without a card; an edit gets a card;
 *  - thinking chunks become one row; the TaCos MCP server is passed in session/new;
 *  - `agy models` lines parse into choices; long briefs split under agy's per-file limit.
 * Run: npx tsx scripts/check-agy-adapter.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-agy-"));
const log = path.join(temp, "requests.jsonl");
const argsLog = path.join(temp, "args.txt");
const fake = path.join(temp, "agy");
fs.writeFileSync(
  fake,
  `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLog)}, args.join(" ") + "\\n");
if (args[0] === "--version") { console.log("1.5.22"); process.exit(0); }
if (args[0] === "models") { console.log("gemini-4-neon-high\\tGemini 4 Neon (High)\\nclaude-sonnet-5-5-low\\tClaude Sonnet 5.5 (Low)"); process.exit(0); }
if (args[0] !== "acp") process.exit(2);
const readline = require("node:readline");
const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const update = (sessionId, body) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: body } });
const sessionId = "agy-session-1";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  fs.appendFileSync(${JSON.stringify(log)}, line + "\\n");
  const message = JSON.parse(line);
  if (message.method === "initialize") return out({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1 } });
  if (message.method === "session/new") return out({ jsonrpc: "2.0", id: message.id, result: { sessionId } });
  if (message.method === "session/load") {
    // ACP replays the loaded conversation, then answers without naming the session.
    update(message.params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OLD REPLY" } });
    return out({ jsonrpc: "2.0", id: message.id, result: null });
  }
  if (message.method === "session/set_mode") return out({ jsonrpc: "2.0", id: message.id, result: {} });
  if (message.method === "session/set_model") {
    if (message.params.modelId !== "gemini-4-neon-high") return out({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Unknown model ID" } });
    return out({ jsonrpc: "2.0", id: message.id, result: {} });
  }
  if (message.method === "session/prompt") {
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "**Checking** the" } });
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: " projects first." } });
    out({ jsonrpc: "2.0", id: 20, method: "session/request_permission", params: { sessionId,
      toolCall: { toolCallId: "t1", title: "tacos / list_projects", kind: "other" },
      options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }] } });
    return;
  }
  if (message.id === 20) {
    out({ jsonrpc: "2.0", id: 21, method: "session/request_permission", params: { sessionId,
      toolCall: { toolCallId: "t2", title: "Edit notes.md", kind: "edit" },
      options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }] } });
    return;
  }
  if (message.id === 21) {
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
    out({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
  }
});
`,
  { mode: 0o755 }
);
process.env.TACOS_AGY_BIN = fake;

type Seen = { type: string; text?: string; id?: string; kind?: string; title?: string; detail?: string; message?: string; decision?: string };

async function turn(cwd: string, model: string | null, brief: string, resume?: { id: string; body: string }) {
  const { getHarnessAdapter } = await import("../src/lib/harness");
  const events: Seen[] = [];
  const cards: string[] = [];
  for await (const event of getHarnessAdapter("agy")!.openTurn({
    sessionId: "t-agy",
    cwd,
    prompt: { system: brief, body: "What is the word?", ...(resume ? { resumeBody: resume.body } : {}) },
    nativeSessionId: resume?.id ?? null,
    model,
    approval: "ask",
    isTurnApproved: () => false,
    waitForApproval: async (request) => {
      cards.push(request.message);
      return "allow";
    },
    mcp: { command: process.execPath, args: ["/tmp/agent-mcp.mjs"], env: { TACOS_AGENT_TOKEN: "synthetic" } },
    timeoutMs: 10_000,
  })) {
    events.push(event as Seen);
  }
  return { events, cards };
}

async function main() {
  setTimeout(() => {
    console.error("check-agy-adapter: timed out");
    process.exit(1);
  }, 30_000).unref();
  const { getHarnessAdapter, FIRST_CLASS_HARNESS_IDS } = await import("../src/lib/harness");
  const { parseAgyModels } = await import("../src/lib/harness/models");
  const { splitBrief } = await import("../src/lib/harness/brief-file");

  assert(FIRST_CLASS_HARNESS_IDS.includes("agy"), "agy is a built-in harness");
  const detect = getHarnessAdapter("agy")!.detect();
  assert(detect.ready && detect.version === "1.5.22" && detect.label === "Antigravity", `agy detect reads --version (${JSON.stringify(detect)})`);
  const models = await getHarnessAdapter("agy")!.listModels();
  // The list opens with "Default model" (agy's own setting), then what `agy models` printed.
  assert(models.length === 3 && models[0].id === "" && models[1].id === "gemini-4-neon-high" && models[1].label === "Gemini 4 Neon (High)", `agy models parse (${JSON.stringify(models)})`);
  assert(parseAgyModels("Loading…\n\nbad line\nx-1\tX One\n").length === 1, "only id<TAB>name lines count");

  const cwd = fs.mkdtempSync(path.join(temp, "run-"));
  const rules = path.join(cwd, ".agents", "rules");
  fs.mkdirSync(rules, { recursive: true });
  fs.writeFileSync(path.join(rules, "tacos-brief-9.md"), "stale part\n");
  const { events, cards } = await turn(cwd, "gemini-4-neon-high", "The word is HERON-41.");

  const argv = fs.readFileSync(argsLog, "utf8");
  assert(/^acp$/m.test(argv), "the turn starts `agy acp`");
  const sent = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method?: string; id?: number; params?: Record<string, unknown> });
  const order = sent.map((line) => line.method).filter(Boolean);
  assert(order.join(",") === "initialize,session/new,session/set_mode,session/set_model,session/prompt", `mode and model come before the prompt (${order})`);
  assert(sent.find((line) => line.method === "session/set_mode")?.params?.modeId === "default", "mode is default (asks before edits)");
  assert(sent.find((line) => line.method === "session/set_model")?.params?.modelId === "gemini-4-neon-high", "the chosen model is set");
  const servers = sent.find((line) => line.method === "session/new")?.params?.mcpServers as { name: string }[];
  assert(servers?.[0]?.name === "tacos", "TaCos MCP is passed in session/new");
  const prompt = JSON.stringify(sent.find((line) => line.method === "session/prompt")?.params?.prompt);
  assert(prompt.includes("What is the word?") && !prompt.includes("HERON-41"), "the prompt carries the message, not the brief");
  assert(fs.readFileSync(path.join(rules, "tacos-brief-1.md"), "utf8").includes("HERON-41"), "the brief is an agy rule file");
  assert(!fs.existsSync(path.join(rules, "tacos-brief-9.md")), "an old brief part is removed");

  const answers = sent.filter((line) => line.id === 20 || line.id === 21) as { id: number; result?: { outcome?: { optionId?: string } } }[];
  assert(answers.find((line) => line.id === 20)?.result?.outcome?.optionId === "allow_once", "a TaCos tool is answered without a card");
  assert(cards.length === 1 && cards[0].includes("Edit notes.md"), `an edit gets a card (${cards})`);
  const thinking = events.filter((event) => event.kind === "thinking");
  assert(thinking.length === 1 && thinking[0].detail === "**Checking** the projects first.", "thinking chunks become one row");
  assert(events.some((event) => event.type === "session" && event.id === "agy-session-1"), "the agy session id is kept for resume");
  assert(events.some((event) => event.type === "delta" && event.text === "Done.") && events.at(-1)?.type === "done", "the reply streams and the turn ends");

  fs.writeFileSync(log, "");
  const loaded = await turn(fs.mkdtempSync(path.join(temp, "run-")), "gemini-4-neon-high", "x", { id: "agy-session-1", body: "MISSED ONLY" });
  const loadSent = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });
  assert(loadSent.some((line) => line.method === "session/load") && !loadSent.some((line) => line.method === "session/new"), "a saved session is loaded");
  assert(JSON.stringify(loadSent.find((line) => line.method === "session/prompt")?.params?.prompt).includes("MISSED ONLY"), "a loaded session gets only what it missed");
  assert(!loaded.events.some((event) => event.type === "delta" && event.text?.includes("OLD REPLY")), "the replayed conversation is not part of the reply");
  assert(loaded.events.some((event) => event.type === "session" && event.id === "agy-session-1") && !loaded.events.some((event) => event.type === "error"), "the loaded session keeps its id");

  const bad = await turn(fs.mkdtempSync(path.join(temp, "run-")), "no-such-model", "x");
  assert(bad.events.some((event) => event.type === "error" && /does not offer the model no-such-model/.test(event.message ?? "")), "an unknown model fails with a clear error");

  const long = Array.from({ length: 30 }, (_, index) => `${index}: ${"规则".repeat(500)}`).join("\n\n");
  const parts = splitBrief(long);
  assert(parts.length > 1 && parts.every((part) => Buffer.byteLength(part) <= 20_000), "long briefs split under agy's per-file limit");
  assert(parts.join("\n\n") === long, "splitting keeps every paragraph");
  assert(splitBrief("x".repeat(45_000)).every((part) => Buffer.byteLength(part) <= 20_000), "one huge paragraph is cut too");

  console.log("check-agy-adapter: pass (acp launch, default mode, set_model, rule-file brief, TaCos tools without a card, edit card, one thinking row, models, split)");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
