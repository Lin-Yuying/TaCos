/**
 * Claude Code turn. TaCos runs Claude Code only on the person's own API key in Anthropic's format
 * (Anthropic's API, or a gateway that speaks it), never on a Claude subscription: Anthropic's terms
 * do not cover another tool driving a subscription login.
 * `--bare` makes that hold on the CLI's side too: it reads only ANTHROPIC_API_KEY, never OAuth or
 * the keychain, and skips hooks, plugins and CLAUDE.md discovery.
 *
 * Built-in tools are off (`--tools ""`); the TaCos MCP server is the only tool source, and the
 * tool route asks for approval, so its tools are allowed here and anything else is refused.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { subscribeToolApprovals, waitForAgentApproval } from "@/lib/agent-sessions";
import { ANTHROPIC_HOST, anthropicBaseUrl } from "@/lib/model-endpoint";
import { writeClaudeBrief } from "../brief-file";
import { extractTurnSlashCommand, replaceTurnUserMessage } from "../commands";
import { rememberDiscoveredCommands } from "../discover-commands";
import { findHarnessBinary } from "../detect-bin";
import { ownEndpoint } from "../own-endpoint";
import { claudePermissionFlags } from "../permission-map";
import { wrapSandboxedSpawn } from "../sandbox";
import { sanitizedHarnessEnv, writeFileNoFollow, killProcessTree } from "../safe-fs";
import { thinkingStep } from "../thinking";
import type { TurnEvent, TurnInput } from "../types";
import type { TurnLog } from "../turn-log";

const TURN_TIMEOUT_MS = 300_000;
const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
// Anything that could move the key to another address, or swap it for a subscription login.
// The address is set again from the member's own API below.
const AUTH_OVERRIDES = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];
const MISSING_SESSION = /No conversation found|session.*not found/i;
export const CLAUDE_NO_KEY = "Claude Code runs only on your own API in Anthropic's format. Add one in Settings → Model API.";

export function claudeEnv(base: NodeJS.ProcessEnv, key: string, baseUrl: string, mcpEnv: Record<string, string>, proxy?: string, bearer = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = sanitizedHarnessEnv(base, mcpEnv);
  for (const name of AUTH_OVERRIDES) delete env[name];
  // Bearer services (OpenRouter, local servers) take ANTHROPIC_AUTH_TOKEN with ANTHROPIC_API_KEY blank.
  if (bearer) {
    env.ANTHROPIC_AUTH_TOKEN = key;
    env.ANTHROPIC_API_KEY = "";
  } else {
    env.ANTHROPIC_API_KEY = key;
  }
  // The key goes only to the address it was added with; Anthropic's own needs no override.
  if (new URL(baseUrl).hostname !== ANTHROPIC_HOST) env.ANTHROPIC_BASE_URL = anthropicBaseUrl(baseUrl);
  if (proxy) for (const name of PROXY_KEYS) env[name] = proxy;
  return env;
}

function writeMcpConfig(cwd: string, mcp: NonNullable<TurnInput["mcp"]>): string {
  const dir = path.join(cwd, ".tacos-claude");
  const file = path.join(dir, "mcp.json");
  const config = { mcpServers: { tacos: { type: "stdio", command: mcp.command, args: mcp.args, env: mcp.env ?? {} } } };
  writeFileNoFollow(cwd, file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/** What this turn sends: only what the resumed session has not seen, when TaCos knows that. */
function messageText(input: TurnInput, resuming: boolean): string {
  const text = resuming ? (input.prompt.resumeBody ?? input.prompt.body) : input.prompt.body;
  return text?.trim() || "Hello";
}

function userLine(text: string, images: NonNullable<TurnInput["images"]>): string {
  const content = [
    { type: "text", text },
    ...images.map((image) => ({
      type: "image",
      source: { type: "base64", media_type: image.mime, data: fs.readFileSync(image.path).toString("base64") },
    })),
  ];
  return JSON.stringify({ type: "user", message: { role: "user", content } });
}

export function claudeArgs(
  input: TurnInput,
  opts: { mcpFile: string | null; briefFile: string; model: string; resume: string | null; planMode?: boolean }
): string[] {
  const permFlags = opts.planMode
    ? ["--tools", "", "--permission-mode", "plan"]
    : claudePermissionFlags(input.approval, input.readOnly, Boolean(input.sharedSandbox));
  const args = [
    "-p",
    "--bare",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...permFlags,
    "--append-system-prompt-file",
    opts.briefFile,
    // Per-machine details (cwd, env) move out of the system prompt, so its cache can be reused.
    "--exclude-dynamic-system-prompt-sections",
    "--model",
    opts.model,
    "--input-format",
    "stream-json",
  ];
  if (opts.mcpFile) args.push("--mcp-config", opts.mcpFile, "--strict-mcp-config", "--allowedTools", "mcp__tacos");
  if (input.effort) args.push("--effort", input.effort);
  if (opts.resume) args.push("--resume", opts.resume);
  return args;
}

export async function* openClaudeTurn(input: TurnInput, log?: TurnLog): AsyncGenerator<TurnEvent> {
  const binary = findHarnessBinary("claude");
  if (!binary) {
    yield { type: "error", message: "Claude Code is not installed on this machine." };
    return;
  }
  const own = ownEndpoint(input);
  // keysForHarness already drops other addresses; this keeps the rule if a caller skips it.
  if (!own || !own.endpoint.anthropic) {
    yield { type: "error", message: CLAUDE_NO_KEY };
    return;
  }
  const mcpFile = input.mcp ? writeMcpConfig(input.cwd, input.mcp) : null;
  const briefFile = writeClaudeBrief(input.cwd, input.prompt.system ?? "");

  const queue: TurnEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (event: TurnEvent) => {
    queue.push(event);
    wake?.();
  };
  const unsubscribe = subscribeToolApprovals(input.sessionId, (card) => {
    push({ type: "approval", requestId: card.requestId, tool: card.tool, message: card.message, description: card.description, params: card.params });
    void waitForAgentApproval(card.requestId, { signal: input.signal }).then((raw) => {
      push({ type: "approval_done", requestId: card.requestId, decision: raw === "accept" ? "allow" : "deny" });
    });
  });

  let child: ChildProcess | null = null;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const finish = (error?: string) => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    unsubscribe();
    if (error) push({ type: "error", message: error });
    push({ type: "done" });
    killProcessTree(child);
  };

  // One attempt. A resume the CLI no longer knows falls back once to a fresh session.
  const start = (resume: string | null) => {
    let stderr = "";
    let streamedText = false;
    let sawOutput = false;
    let sawAnyText = false;
    let needParaBreak = false;
    let thinkingText = "";
    let thinkingCount = 0;
    let activeThinkingId = "";
    let lastThinkingPushAt = 0;
    let lastContextTokens = 0;
    let lastCachedTokens = 0;
    let sawToolUse = false;
    const activeTools = new Map<string, { name: string; input?: unknown }>();
    const extractBlockText = (content: unknown): string | undefined => {
      if (typeof content === "string") return content.slice(0, 8_000);
      if (Array.isArray(content)) {
        const joined = content
          .map((item) => (item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string" ? (item as { text: string }).text : ""))
          .filter(Boolean)
          .join("\n");
        if (joined) return joined.slice(0, 8_000);
      }
      return undefined;
    };
    const images = input.images ?? [];
    const rawMsg = messageText(input, Boolean(resume));
    const parsedCmd = extractTurnSlashCommand(rawMsg);
    const planMode = parsedCmd?.command === "plan";
    const outgoingMsg = planMode
      ? replaceTurnUserMessage(
          rawMsg,
          parsedCmd.args || "Analyze the current task and propose a clear step-by-step plan before making any edits."
        )
      : rawMsg;
    try {
      const launch = wrapSandboxedSpawn(
        binary,
        claudeArgs(input, { mcpFile, briefFile, model: own.model, resume, planMode }),
        input.sharedSandbox,
        { cwd: input.cwd, extraReadFiles: input.mcp?.args[0] ? [input.mcp.args[0]] : [] }
      );
      child = spawn(launch.command, launch.args, {
        cwd: input.cwd,
        env: claudeEnv(process.env, own.key, own.endpoint.baseUrl, {}, input.proxy, own.endpoint.bearer),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      finish(err instanceof Error ? err.message : "Could not start Claude Code.");
      return;
    }
    const proc = child;
    proc.stdin?.on("error", () => {});
    proc.stdin?.end(`${userLine(outgoingMsg, images)}\n`);

    const handle = (line: string) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const type = String(message.type ?? "");
      if (type === "system" && message.subtype === "init") {
        // A resumed session keeps its id; a new one is saved so the next turn can continue it.
        if (typeof message.session_id === "string" && message.session_id !== resume) {
          push({ type: "session", id: message.session_id });
        }
        if (Array.isArray(message.slash_commands) && message.slash_commands.length > 0) {
          const commands = message.slash_commands
            .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
            .map((name) => ({ name: name.replace(/^\/+/, "").trim(), description: "", source: "discovered" as const }));
          if (commands.length > 0) {
            rememberDiscoveredCommands("claude", commands);
            push({ type: "commands", commands });
          }
        }
        return;
      }
      if (type === "stream_event") {
        const event = (message.event ?? {}) as Record<string, unknown>;
        const delta = event.delta as Record<string, unknown> | undefined;
        if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
          if (!activeThinkingId) activeThinkingId = `thinking-${++thinkingCount}`;
          thinkingText += delta.thinking;
          const now = Date.now();
          if (thinkingText.trim() && (lastThinkingPushAt === 0 || now - lastThinkingPushAt >= 80 || delta.thinking.includes("\n"))) {
            lastThinkingPushAt = now;
            const step = thinkingStep(activeThinkingId, thinkingText, "running");
            if (step) push(step);
          }
          return;
        }
        if (event.type === "content_block_stop" && thinkingText) {
          const id = activeThinkingId || `thinking-${++thinkingCount}`;
          const step = thinkingStep(id, thinkingText, "done");
          thinkingText = "";
          activeThinkingId = "";
          lastThinkingPushAt = 0;
          if (step) push(step);
          return;
        }
        if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text) {
          streamedText = true;
          sawOutput = true;
          const piece = needParaBreak && sawAnyText && !/^\s/.test(delta.text) ? `\n\n${delta.text}` : delta.text;
          needParaBreak = false;
          if (delta.text.trim()) sawAnyText = true;
          push({ type: "delta", text: piece });
        }
        return;
      }
      if (type === "assistant") {
        const assistantMsg = message.message as { content?: unknown; usage?: Record<string, unknown> } | undefined;
        if (assistantMsg?.usage) {
          const num = (value: unknown) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
          const read = num(assistantMsg.usage.cache_read_input_tokens);
          const callInput = num(assistantMsg.usage.input_tokens) + read + num(assistantMsg.usage.cache_creation_input_tokens);
          if (callInput > 0) {
            lastContextTokens = callInput;
            lastCachedTokens = read;
          }
        }
        const content = assistantMsg?.content;
        if (!Array.isArray(content)) return;
        for (const part of content) {
          const block = (part ?? {}) as { type?: string; text?: string; name?: string; id?: string; input?: unknown };
          if (!streamedText && block.type === "text" && block.text) {
            sawOutput = true;
            push({ type: "delta", text: block.text });
          }
          if (block.type === "tool_use") {
            sawOutput = true;
            sawToolUse = true;
            if (sawAnyText) needParaBreak = true;
            const id = String(block.id ?? block.name ?? "tool");
            const name = String(block.name ?? "tool");
            activeTools.set(id, { name, input: block.input });
            const detail = block.input !== undefined ? JSON.stringify({ arguments: block.input }).slice(0, 4_000) : undefined;
            push({ type: "step", id, kind: "tool", title: name, ...(detail ? { detail } : {}), status: "running" });
          }
        }
        return;
      }
      if (type === "user") {
        const content = (message.message as { content?: unknown } | undefined)?.content;
        if (!Array.isArray(content)) return;
        for (const part of content) {
          const block = (part ?? {}) as { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown };
          if (block.type === "tool_result") {
            const id = String(block.tool_use_id ?? "tool");
            const remembered = activeTools.get(id);
            activeTools.delete(id);
            const output = extractBlockText(block.content);
            const detailObj: Record<string, unknown> = {};
            if (remembered?.input !== undefined) detailObj.arguments = remembered.input;
            if (output) detailObj.output = output;
            const detail = Object.keys(detailObj).length > 0 ? JSON.stringify(detailObj).slice(0, 8_000) : undefined;
            push({
              type: "step",
              id,
              kind: "tool",
              title: remembered?.name ?? "tool",
              ...(detail ? { detail } : {}),
              status: block.is_error ? "error" : "done",
            });
          }
        }
        return;
      }
      if (type === "result") {
        const usage = message.usage as Record<string, unknown> | undefined;
        if (usage) {
          const num = (value: unknown) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
          const read = num(usage.cache_read_input_tokens);
          const inputTokens = num(usage.input_tokens) + read + num(usage.cache_creation_input_tokens);
          const contextTokens = lastContextTokens > 0 ? lastContextTokens : !sawToolUse ? inputTokens : 0;
          const contextCached = lastContextTokens > 0 ? lastCachedTokens : !sawToolUse ? read : 0;
          // Anthropic counts cache reads and writes apart from input_tokens; TaCos counts all input.
          push({
            type: "usage",
            usage: {
              inputTokens,
              outputTokens: num(usage.output_tokens),
              cachedTokens: read,
              reasoningTokens: 0,
              ...(contextTokens > 0 ? { contextTokens, lastCachedTokens: contextCached } : {}),
            },
          });
        }
        const failed = Boolean(message.is_error) || (typeof message.subtype === "string" && message.subtype !== "success");
        const detail = (typeof message.result === "string" && message.result) || (Array.isArray(message.errors) ? message.errors.join(" ") : "");
        if (failed && resume && !sawOutput && MISSING_SESSION.test(detail)) {
          retry = true;
          proc.kill();
          return;
        }
        finish(failed ? detail || "Claude Code reported an error." : undefined);
      }
    };

    let retry = false;
    let buffer = "";
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) handle(line);
        if (finished || retry) return;
        index = buffer.indexOf("\n");
      }
    });
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
      void log?.write(chunk);
    });
    proc.on("error", (err) => finish(`Could not start Claude Code: ${err.message}`));
    proc.on("close", (code) => {
      if (retry && !finished) {
        start(null);
        return;
      }
      if (finished) return;
      if (resume && !sawOutput && MISSING_SESSION.test(stderr)) {
        start(null);
        return;
      }
      const detail = stderr.trim() ? stderr.trim().split("\n").slice(-3).join(" ") : `Claude Code exited with code ${code ?? "unknown"}.`;
      finish(code === 0 ? undefined : detail);
    });
  };

  timer = setTimeout(() => finish("Claude Code took longer than its time limit."), input.timeoutMs ?? TURN_TIMEOUT_MS);
  const onAbort = () => finish("The turn was cancelled.");
  input.signal?.addEventListener("abort", onAbort, { once: true });
  if (input.signal?.aborted) finish("The turn was cancelled.");
  else start(input.nativeSessionId ?? null);

  try {
    while (true) {
      while (queue.length > 0) {
        const event = queue.shift()!;
        yield event;
        if (event.type === "done") return;
      }
      if (finished && queue.length === 0) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = null;
    }
  } finally {
    if (timer) clearTimeout(timer);
    unsubscribe();
    input.signal?.removeEventListener("abort", onAbort);
    killProcessTree(child as ChildProcess | null);
    void mcpFile;
  }
}
