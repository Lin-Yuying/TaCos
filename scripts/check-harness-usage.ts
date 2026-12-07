/**
 * Usage with the prompt cache, for the harnesses that report it. Fake CLIs print the shapes
 * their real versions print (checked against pi-ai's Usage type, OpenCode 1.19's step-finish
 * part and WorkBuddy 2.171's headless result), so this runs offline:
 *  - Pi: one usage per assistant message_end; input excludes cache reads and writes;
 *  - OpenCode: one tokens object per step_finish, the same part counted once;
 *  - WorkBuddy: one usage on the result, read as an Anthropic-style split only when the cache
 *    count could not fit inside input_tokens;
 *  - every adapter's last usage event is the turn total, and inputTokens includes the cache.
 * Antigravity and the ACP adapter report no cache counts and are not checked here.
 * Run: npx tsx scripts/check-harness-usage.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessId, TurnEvent, TurnUsage } from "../src/lib/harness/types";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-usage-"));
function fake(name: string, body: string) {
  const file = path.join(temp, name);
  fs.writeFileSync(file, `#!${process.execPath}\nconst args = process.argv.slice(2);\nif (args.includes("--version")) { console.log("9.9.9"); process.exit(0); }\nconst say = (m) => console.log(JSON.stringify(m));\n${body}\n`, { mode: 0o755 });
  return file;
}

process.env.TACOS_PI_BIN = fake("pi", `
say({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ok" } });
say({ type: "message_end", message: { role: "assistant", content: [], usage: { input: 100, output: 10, cacheRead: 2000, cacheWrite: 0, reasoning: 4, totalTokens: 2110 } } });
say({ type: "message_end", message: { role: "assistant", content: [], usage: { input: 50, output: 20, cacheRead: 2100, cacheWrite: 30, totalTokens: 2200 } } });
say({ type: "turn_end", message: { stopReason: "stop" } });
say({ type: "agent_settled" });`);

process.env.TACOS_OPENCODE_BIN = fake("opencode", `
const step = (id, input, read) => ({ type: "step_finish", part: { id, type: "step-finish", tokens: { input, output: 7, reasoning: 1, cache: { read, write: 0 } } } });
say({ type: "text", part: { type: "text", text: "ok", time: { end: 1 } } });
say(step("p1", 300, 0));
say(step("p1", 300, 0));
say(step("p2", 40, 900));
process.exit(0);`);

process.env.TACOS_CODEBUDDY_BIN = fake("codebuddy", `
process.stdin.resume();
process.stdin.on("end", () => {});
const split = process.env.CHECK_SPLIT === "1";
say({ type: "assistant", message: { content: [{ type: "text", text: "ok" }] } });
say({ type: "result", subtype: "success", is_error: false, result: "ok",
  usage: split ? { input_tokens: 80, output_tokens: 9, cache_read_input_tokens: 1200, cache_creation_input_tokens: 20 }
               : { input_tokens: 1500, output_tokens: 9, cache_read_input_tokens: 1200, cache_creation_input_tokens: 0 } });
setTimeout(() => process.exit(0), 50);`);

const KEYS = {
  env: { TACOS_MODEL_KEY_AA11: "sk-synthetic" },
  endpoints: [{ id: "endpoint-aa11", label: "Test", baseUrl: "https://api.example.test/v1", envVar: "TACOS_MODEL_KEY_AA11", models: ["m1"], anthropic: false }],
};

async function run(id: HarnessId): Promise<{ events: TurnEvent[]; last: TurnUsage | undefined }> {
  const { getHarnessAdapter } = await import("../src/lib/harness");
  const cwd = fs.mkdtempSync(path.join(temp, `${id}-`));
  const events: TurnEvent[] = [];
  for await (const event of getHarnessAdapter(id)!.openTurn({
    sessionId: `t-${id}`,
    cwd,
    prompt: { system: "brief", body: "hello" },
    model: id === "opencode" ? null : "endpoint-aa11/m1",
    keys: id === "opencode" ? null : KEYS,
    approval: "ask",
    isTurnApproved: () => false,
    waitForApproval: async () => "allow",
    timeoutMs: 10_000,
  })) {
    events.push(event);
  }
  const usages = events.filter((event): event is Extract<TurnEvent, { type: "usage" }> => event.type === "usage");
  return { events, last: usages.at(-1)?.usage };
}

async function main() {
  setTimeout(() => {
    console.error("check-harness-usage: timed out");
    process.exit(1);
  }, 60_000).unref();

  const pi = await run("pi");
  assert(!pi.events.some((event) => event.type === "error"), `pi turn ends cleanly (${JSON.stringify(pi.events.filter((e) => e.type === "error"))})`);
  assert(pi.last?.inputTokens === 100 + 2000 + 50 + 2100 + 30, `pi input counts the cache (${JSON.stringify(pi.last)})`);
  assert(pi.last?.cachedTokens === 4100 && pi.last.outputTokens === 30 && pi.last.reasoningTokens === 4, `pi totals both calls (${JSON.stringify(pi.last)})`);

  const opencode = await run("opencode");
  assert(opencode.last?.inputTokens === 300 + 40 + 900, `opencode counts each step once (${JSON.stringify(opencode.last)})`);
  assert(opencode.last?.cachedTokens === 900 && opencode.last.outputTokens === 14 && opencode.last.reasoningTokens === 2, `opencode totals (${JSON.stringify(opencode.last)})`);

  const inclusive = await run("codebuddy");
  assert(inclusive.last?.inputTokens === 1500 && inclusive.last.cachedTokens === 1200, `WorkBuddy input that already includes the cache stays as is (${JSON.stringify(inclusive.last)})`);
  process.env.CHECK_SPLIT = "1";
  const split = await run("codebuddy");
  assert(split.last?.inputTokens === 80 + 1200 + 20 && split.last.cachedTokens === 1200, `WorkBuddy split usage adds the cache (${JSON.stringify(split.last)})`);

  console.log("check-harness-usage: pass (Pi per message, OpenCode per step once, WorkBuddy result; input includes cache, cachedTokens = cache reads)");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
