/**
 * Claude Code is a built-in harness that runs only on the member's own API in Anthropic's format.
 * A fake `claude` answers --version and a stream-json turn, so this runs offline:
 *  - `--bare`, built-in tools off, the TaCos MCP config is strict and only mcp__tacos is allowed;
 *  - ANTHROPIC_API_KEY carries the key; auth-token, OAuth and cloud overrides are removed, and the
 *    base URL is the API's own (unset for api.anthropic.com), never one from the environment;
 *  - adding an API asks /messages with an empty request (no model, nothing billed) whether it speaks
 *    Anthropic's format; a model list in both shapes does not count (x-api-key when Bearer is refused);
 *  - only APIs in Anthropic's format reach Claude Code; no key means a clear error, not a login;
 *  - the brief goes to a file, the message goes on stdin;
 *  - the session id is kept, a resume sends --resume, an unknown session falls back once;
 *  - usage counts cache reads and writes as input and reports cache reads as cached.
 * Run: npx tsx scripts/check-claude-adapter.ts
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-claude-"));
const argsLog = path.join(temp, "args.jsonl");
const fake = path.join(temp, "claude");
fs.writeFileSync(
  fake,
  `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("3.1.4 (Claude Code)"); process.exit(0); }
const env = {};
for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK"]) env[name] = process.env[name] ?? null;
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { stdin += chunk; });
process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify({ args, env, stdin }) + "\\n");
  const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
  const at = args.indexOf("--resume");
  const resume = at >= 0 ? args[at + 1] : null;
  if (resume === "gone") {
    out({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: gone"] });
    process.exit(1);
  }
  out({ type: "system", subtype: "init", session_id: resume ?? "claude-session-1" });
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Looking it up." } } });
  out({ type: "stream_event", event: { type: "content_block_stop" } });
  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "mcp__tacos__list_projects" }] } });
  out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1" }] } });
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Done." } } });
  out({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } });
  out({ type: "result", subtype: "success", result: "Done.", usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 5 } });
});
`,
  { mode: 0o755 }
);
process.env.TACOS_CLAUDE_BIN = fake;
// Values the adapter must not pass on: another address, a token, a subscription login.
process.env.ANTHROPIC_BASE_URL = "https://elsewhere.example";
process.env.ANTHROPIC_AUTH_TOKEN = "synthetic-token";
process.env.CLAUDE_CODE_OAUTH_TOKEN = "synthetic-oauth";
process.env.CLAUDE_CODE_USE_BEDROCK = "1";

type Seen = { type: string; text?: string; id?: string; kind?: string; status?: string; message?: string; usage?: { inputTokens: number; cachedTokens: number; outputTokens: number } };
type Call = { args: string[]; env: Record<string, string | null>; stdin: string };

const KEY = "sk-ant-synthetic-0000";

async function turn(cwd: string, opts: { model: string; keys: import("../src/lib/harness/types").HarnessKeys | null; resume?: string | null }) {
  const { getHarnessAdapter } = await import("../src/lib/harness");
  const events: Seen[] = [];
  for await (const event of getHarnessAdapter("claude")!.openTurn({
    sessionId: "t-claude",
    cwd,
    prompt: { system: "The word is HERON-41.", body: "What is the word?" },
    model: opts.model,
    approval: "ask",
    keys: opts.keys,
    nativeSessionId: opts.resume ?? null,
    isTurnApproved: () => false,
    waitForApproval: async () => "allow",
    mcp: { command: process.execPath, args: ["/tmp/agent-mcp.mjs"], env: { TACOS_AGENT_TOKEN: "synthetic" } },
    timeoutMs: 10_000,
  })) {
    events.push(event as Seen);
  }
  return events;
}

function calls(): Call[] {
  if (!fs.existsSync(argsLog)) return [];
  return fs.readFileSync(argsLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call);
}

async function main() {
  setTimeout(() => {
    console.error("check-claude-adapter: timed out");
    process.exit(1);
  }, 30_000).unref();
  const { getHarnessAdapter, FIRST_CLASS_HARNESS_IDS } = await import("../src/lib/harness");
  const { keysForHarness } = await import("../src/lib/model-endpoint");

  assert(FIRST_CLASS_HARNESS_IDS.includes("claude"), "claude is a built-in harness");
  assert((FIRST_CLASS_HARNESS_IDS as readonly string[]).includes("dsh"), "dsh is a built-in harness");

  // Adding an API asks /messages whether it speaks Anthropic's format. A local service plays four kinds.
  const { checkEndpointInput } = await import("../src/lib/model-endpoint");
  const server = http.createServer((req, res) => {
    const bearer = req.headers.authorization === "Bearer sk-probe";
    const xKey = req.headers["x-api-key"] === "sk-probe" && req.headers["anthropic-version"];
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url === "/claude-gw/v1/models" && (bearer || xKey)) return send(200, { data: [{ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }], object: "list" });
    if (req.url === "/x-key-only/v1/models" && xKey) return send(200, { data: [{ type: "model", id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }], has_more: false });
    if (req.url === "/openai/v1/models" && bearer) return send(200, { object: "list", data: [{ object: "model", id: "gpt-6-luna", owned_by: "x" }] });
    // Lists models in both shapes, as some gateways do, but refuses Anthropic's Messages API.
    if (req.url === "/both-shapes/v1/models" && bearer) return send(200, { object: "list", data: [{ object: "model", type: "model", id: "gpt-6-luna", display_name: "GPT", owned_by: "x" }] });
    if (req.method === "POST" && req.url?.endsWith("/v1/messages")) {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        if (body !== "{}") return send(500, { error: "the format check must name no model" });
        if (!xKey) return send(401, { type: "error", error: { type: "authentication_error" } });
        if (req.url === "/claude-gw/v1/messages" || req.url === "/x-key-only/v1/messages") return send(400, { type: "error", error: { type: "invalid_request_error", message: "model is required" } });
        if (req.url === "/both-shapes/v1/messages") return send(403, { type: "error", error: { type: "permission_error", message: "This group does not allow /v1/messages dispatch" } });
        send(404, { error: "not found" });
      });
      return;
    }
    return send(401, { error: "no" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const probeOf = (where: string) => checkEndpointInput({ label: where, baseUrl: `${root}/${where}/v1`, key: "sk-probe", models: "" });
  const gw = await probeOf("claude-gw");
  assert(gw.verified && gw.anthropic && gw.models[0] === "claude-opus-5-5", `a gateway with Anthropic's model list counts as Anthropic (${JSON.stringify(gw)})`);
  const xOnly = await probeOf("x-key-only");
  assert(xOnly.verified && xOnly.anthropic, "a service that wants x-api-key is tried that way before the key counts as rejected");
  const openai = await probeOf("openai");
  assert(openai.verified && !openai.anthropic, "an OpenAI service does not count as Anthropic");
  const both = await probeOf("both-shapes");
  assert(both.verified && !both.anthropic, "a gateway that lists models in both shapes but refuses /messages does not count");
  let rejected = "";
  try {
    await checkEndpointInput({ label: "x", baseUrl: `${root}/claude-gw/v1`, key: "sk-wrong", models: "" });
  } catch (error) {
    rejected = error instanceof Error ? error.message : String(error);
  }
  assert(/rejected/.test(rejected), "a key refused both ways is still rejected");
  server.close();

  const apis = [
    { id: "endpoint-aa11", label: "Anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: KEY, models: ["claude-sonnet-5-5"] },
    { id: "endpoint-bb22", label: "Gateway", baseUrl: "https://gateway.example/v1", apiKey: "sk-other", models: ["gpt-6-luna"] },
    { id: "endpoint-cc33", label: "Claude gateway", baseUrl: "https://claude-gw.example/v1", apiKey: "sk-gw", models: ["claude-opus-5-5"], anthropic: true },
  ];
  const keys = keysForHarness(apis, "claude");
  assert(keys && keys.endpoints.map((endpoint) => endpoint.id).join() === "endpoint-aa11,endpoint-cc33", "Anthropic's API and an Anthropic-format gateway reach Claude Code");
  assert(!Object.values(keys.env).includes("sk-other"), "an OpenAI-format gateway's key never reaches Claude Code");
  assert(keysForHarness([apis[1]], "claude") === null, "no Anthropic-format API means no keys");
  assert(keysForHarness(apis, "pi")?.endpoints.length === 3, "other harnesses still see every endpoint");

  const cwd = fs.mkdtempSync(path.join(temp, "run-"));
  const noKey = await turn(cwd, { model: "endpoint-aa11/claude-sonnet-5-5", keys: null });
  assert(noKey.some((event) => event.type === "error" && /own API in Anthropic/.test(event.message ?? "")), "without a key the turn says so");
  assert(calls().length === 0, "without a key Claude Code never starts, so no login is used");
  const forged = await turn(cwd, {
    model: "endpoint-bb22/claude-sonnet-5-5",
    keys: { env: { TACOS_MODEL_KEY_BB22: "sk-other" }, endpoints: [{ id: "endpoint-bb22", label: "x", baseUrl: "https://gateway.example/v1", envVar: "TACOS_MODEL_KEY_BB22", models: [], anthropic: false }] },
  });
  assert(forged.some((event) => event.type === "error") && calls().length === 0, "an API not in Anthropic's format is refused even if passed in");

  const events = await turn(cwd, { model: "endpoint-aa11/claude-sonnet-5-5", keys });
  const first = calls()[0];
  const a = first.args;
  assert(a.includes("-p") && a.includes("--bare"), `runs headless and bare (${a.join(" ")})`);
  assert(a.includes("--permission-mode"), "Mode 2 maps approval to native permission-mode");
  assert(a.includes("--strict-mcp-config") && a[a.indexOf("--allowedTools") + 1] === "mcp__tacos", "TaCos MCP config is strict and allowed");
  assert(a[a.indexOf("--model") + 1] === "claude-sonnet-5-5", "the model goes without the endpoint id");
  assert(!a.includes("--resume"), "a first turn does not resume");
  assert(!a.join(" ").includes(KEY), "the key is never an argument");
  const mcp = JSON.parse(fs.readFileSync(a[a.indexOf("--mcp-config") + 1], "utf8"));
  assert(mcp.mcpServers?.tacos?.type === "stdio" && mcp.mcpServers.tacos.env.TACOS_AGENT_TOKEN === "synthetic", "the MCP config names the TaCos server");
  const brief = fs.readFileSync(a[a.indexOf("--append-system-prompt-file") + 1], "utf8");
  assert(brief.includes("HERON-41"), "the brief is a file");
  assert(first.stdin.includes("What is the word?") && !first.stdin.includes("HERON-41"), "stdin carries the message, not the brief");
  assert(first.env.ANTHROPIC_API_KEY === KEY, "the key goes in ANTHROPIC_API_KEY");
  for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK"]) {
    assert(first.env[name] === null, `${name} is removed`);
  }

  // On an Anthropic-format gateway the key goes to that gateway's address, not one from the environment.
  await turn(cwd, { model: "endpoint-cc33/claude-opus-5-5", keys });
  const viaGateway = calls()[1];
  assert(viaGateway.env.ANTHROPIC_API_KEY === "sk-gw" && viaGateway.env.ANTHROPIC_BASE_URL === "https://claude-gw.example", `the gateway's own address is the base URL (${viaGateway.env.ANTHROPIC_BASE_URL})`);
  assert(viaGateway.env.CLAUDE_CODE_OAUTH_TOKEN === null && viaGateway.env.ANTHROPIC_AUTH_TOKEN === null, "no login rides along on a gateway either");

  assert(events.some((event) => event.type === "session" && event.id === "claude-session-1"), "the session id is kept");
  assert(events.filter((event) => event.kind === "thinking").length === 1, "thinking becomes one row");
  assert(events.some((event) => event.kind === "tool" && event.status === "done"), "a TaCos tool call shows as a step");
  assert(events.filter((event) => event.type === "delta").map((event) => event.text).join("") === "Done.", "the reply streams once");
  const usage = events.find((event) => event.type === "usage")?.usage;
  assert(usage?.inputTokens === 1000 && usage.cachedTokens === 900 && usage.outputTokens === 5, `usage counts the cache (${JSON.stringify(usage)})`);
  assert(events.at(-1)?.type === "done" && !events.some((event) => event.type === "error"), "the turn ends cleanly");

  const resumed = await turn(cwd, { model: "endpoint-aa11/claude-sonnet-5-5", keys, resume: "claude-session-1" });
  const second = calls()[2].args;
  assert(second[second.indexOf("--resume") + 1] === "claude-session-1", "the next turn resumes");
  assert(!resumed.some((event) => event.type === "session"), "a resumed session keeps its id");

  const fellBack = await turn(cwd, { model: "endpoint-aa11/claude-sonnet-5-5", keys, resume: "gone" });
  const tries = calls().slice(3);
  assert(tries.length === 2 && tries[0].args.includes("--resume") && !tries[1].args.includes("--resume"), "an unknown session falls back once");
  assert(fellBack.some((event) => event.type === "session" && event.id === "claude-session-1") && !fellBack.some((event) => event.type === "error"), "the fallback starts a new session");

  const detect = getHarnessAdapter("claude")!.detect();
  assert(detect.installed && detect.binary === fake, `detect finds the binary (${JSON.stringify(detect)})`);

  console.log("check-claude-adapter: pass (bare, tools off, strict MCP, Anthropic-format APIs only with their own address, format read on add, no login, brief file, resume and fallback, cache usage)");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
