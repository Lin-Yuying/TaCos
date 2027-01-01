/**
 * WorkBuddy / codebuddy turn (H-P4-23).
 * Mounts TaCos MCP via --mcp-config --strict-mcp-config.
 * Builtin tools stay off; headless -y pre-authorizes MCP.
 * Write cards are mediated in /api/agent/tools.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { subscribeToolApprovals, waitForAgentApproval } from "@/lib/agent-sessions";
import { findHarnessBinary } from "../detect-bin";
import { ownEndpoint, type OwnEndpoint } from "../own-endpoint";
import { codebuddyPermissionFlags } from "../permission-map";
import { wrapSandboxedSpawn } from "../sandbox";
import { thinkingStep } from "../thinking";
import type { TurnEvent, TurnInput } from "../types";
import type { TurnLog } from "../turn-log";
import { count, usageTotal } from "../usage";
import { writeBriefFile } from "../brief-file";
import { extractTurnSlashCommand, replaceTurnUserMessage } from "../commands";
import { rememberDiscoveredCommands } from "../discover-commands";
import { killProcessTree, sanitizedHarnessEnv, writeFileNoFollow } from "../safe-fs";

const TURN_TIMEOUT_MS = 300_000;
// The login cannot be read ahead of a turn, so it shows up here: as reply text, on a failed result.
const SIGNED_OUT = /^Authentication required/;
const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

// WorkBuddy only accepts a model it finds in a models.json. The turn gets its own config dir, so
// members sharing a project cannot overwrite each other's file and this machine's login stays out.
function writeOwnConfig(own: OwnEndpoint): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-codebuddy-"));
  try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  const model = {
    id: own.model,
    name: own.model,
    vendor: own.endpoint.label,
    // Names the variable, never the key: WorkBuddy reads the value from this turn's environment.
    apiKey: `\${${own.endpoint.envVar}}`,
    url: `${own.endpoint.baseUrl}/chat/completions`,
    supportsToolCall: true,
  };
  writeFileNoFollow(dir, path.join(dir, "models.json"), `${JSON.stringify({ models: [model], availableModels: [own.model] }, null, 2)}\n`, { mode: 0o600 });
  return dir;
}

function buildEnv(
  proxy: string | undefined,
  own: OwnEndpoint | null,
  configDir: string | null
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = sanitizedHarnessEnv(process.env);
  if (own && configDir) {
    // Either of these would win over the models.json key.
    delete env.CODEBUDDY_AUTH_TOKEN;
    delete env.CODEBUDDY_API_KEY;
    env.CODEBUDDY_CONFIG_DIR = configDir;
    env[own.endpoint.envVar] = own.key;
  }
  if (proxy) {
    for (const key of PROXY_KEYS) env[key] = proxy;
  }
  return env;
}

function writeMcpConfig(cwd: string, mcp: NonNullable<TurnInput["mcp"]>): string {
  const dir = path.join(cwd, ".tacos-codebuddy");
  const file = path.join(dir, "mcp.json");
  const config = {
    mcpServers: {
      tacos: {
        command: mcp.command,
        args: mcp.args,
        env: mcp.env ?? {},
        // Listed up front, so the model calls them at once instead of searching for them first.
        alwaysLoad: true,
      },
    },
  };
  writeFileNoFollow(cwd, file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return file;
}

// Decision 8: the brief reaches the harness through its instruction file, not the message.
function messageText(input: TurnInput): string {
  const text = input.nativeSessionId && input.prompt.resumeBody !== undefined ? input.prompt.resumeBody : input.prompt.body;
  return text?.trim() || "Hello";
}


function imageMessage(input: TurnInput, images: NonNullable<TurnInput["images"]>): string {
  const content = [
    { type: "text", text: messageText(input) },
    ...images.map((image) => ({
      type: "image",
      source: { type: "base64", media_type: image.mime, data: fs.readFileSync(image.path).toString("base64") },
    })),
  ];
  return JSON.stringify({ type: "user", message: { role: "user", content } });
}

export async function* openCodebuddyTurn(input: TurnInput, log?: TurnLog): AsyncGenerator<TurnEvent> {
  const binary = findHarnessBinary("codebuddy");
  if (!binary) {
    yield { type: "error", message: "WorkBuddy (codebuddy) is not installed on this machine." };
    yield { type: "done" };
    return;
  }

  const rawMsg = messageText(input);
  const parsedCmd = extractTurnSlashCommand(rawMsg);
  const planMode = parsedCmd?.command === "plan";
  const outgoingMsg = planMode
    ? replaceTurnUserMessage(
        rawMsg,
        parsedCmd.args || "Analyze the current task and propose a clear step-by-step plan before making any edits."
      )
    : rawMsg;

  const mcpFile = input.mcp ? writeMcpConfig(input.cwd, input.mcp) : null;
  const permFlags = planMode
    ? ["--tools", "", "--permission-mode", "plan"]
    : codebuddyPermissionFlags(input.approval, input.readOnly, Boolean(input.sharedSandbox));
  const args = [
    "--print",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    ...permFlags,
    ...(input.readOnly ? ["--no-session-persistence"] : []),
    ...(input.nativeSessionId && !input.readOnly ? ["--resume", input.nativeSessionId] : []),
  ];
  if (mcpFile) {
    args.push("--mcp-config", mcpFile, "--strict-mcp-config");
  }
  const own = ownEndpoint(input);
  const configDir = own && writeOwnConfig(own);
  if (input.model) {
    args.push("--model", own?.model ?? input.model);
  }
  if (input.effort) {
    args.push("--effort", input.effort);
  }
  // Decision 8: CodeBuddy reads the brief from CODEBUDDY.md in its working directory.
  writeBriefFile(input.cwd, "codebuddy", input.prompt.system);
  // Only stdin takes images.
  const images = input.images ?? [];
  if (images.length) args.push("--input-format", "stream-json");
  else args.push("--", outgoingMsg);

  const queue: TurnEvent[] = [];
  let queuedBytes=0;
  let wake: (() => void) | null = null;
  const push = (event: TurnEvent) => {
    queue.push(event);queuedBytes+=Buffer.byteLength(JSON.stringify(event));
    if(queuedBytes>=1024*1024)child?.stdout?.pause();
    wake?.();
  };

  const unsubscribe = subscribeToolApprovals(input.sessionId, (card) => {
    push({
      type: "approval",
      requestId: card.requestId,
      tool: card.tool,
      message: card.message,
      description: card.description,
      params: card.params,
    });
    void waitForAgentApproval(card.requestId, { signal: input.signal }).then((raw) => {
      const decision = raw === "accept" ? "allow" : "deny";
      push({ type: "approval_done", requestId: card.requestId, decision });
    });
  });

  let child: ChildProcess | null = null;
  let finished = false;
  let stderr = "";
  let streamedText = false;
  let thinkingText = "";
  let thinkingCount = 0;
  let activeThinkingId = "";
  let lastThinkingPushAt = 0;

  // After the process exits: it keeps writing logs to this dir until then.
  const removeConfig = () => {
    if (configDir) fs.rmSync(/* turbopackIgnore: true */ configDir, { recursive: true, force: true });
    if (mcpFile) fs.rmSync(/* turbopackIgnore: true */ mcpFile, { force: true });
  };

  const finish = (error?: string) => {
    if (finished) return;
    finished = true;
    unsubscribe();
    if (error) push({ type: "error", message: error });
    push({ type: "done" });
    killProcessTree(child);
    wake?.();
  };

  try {
    const launch = wrapSandboxedSpawn(binary, args, input.sharedSandbox, {
      cwd: input.cwd,
      extraReadFiles: input.mcp?.args[0] ? [input.mcp.args[0]] : [],
    });
    child = spawn(launch.command, launch.args, {
      cwd: input.cwd,
      env: buildEnv(input.proxy, own, configDir),
      stdio: [images.length ? "pipe" : "ignore", "pipe", "pipe"],
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(images.length ? `${imageMessage(input, images)}\n` : undefined);
  } catch (err) {
    removeConfig();
    finish(err instanceof Error ? err.message : "Could not start WorkBuddy.");
  }
  child?.once("close", removeConfig);

  const timer = setTimeout(() => finish("WorkBuddy took longer than its time limit."), input.timeoutMs ?? TURN_TIMEOUT_MS);

  if (child?.stdout) {
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) handleLine(line);
        if (finished) return;
        index = buffer.indexOf("\n");
      }
    });
  } else if (child) {
    finish("WorkBuddy did not provide a stream.");
  }

  if (child?.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
      if(log){child?.stderr?.pause();void log?.write(chunk).finally(()=>child?.stderr?.resume());}
    });
  }

  child?.on("error", (err) => finish(`Could not start WorkBuddy: ${err.message}`));
  child?.on("exit", (code) => {
    if (!finished) {
      const detail = stderr.trim()
        ? stderr.trim().split("\n").slice(-3).join(" ")
        : `WorkBuddy exited with code ${code ?? "unknown"}.`;
      finish(code === 0 ? undefined : detail);
    }
  });

  let announcedSession = input.nativeSessionId ?? "";
  let sawAnyText = false;
  let needParaBreak = false;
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
  function handleLine(line: string) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const candidateSession =
      (typeof message.session_id === "string" && message.session_id) ||
      (typeof message.sessionId === "string" && message.sessionId) ||
      "";
    if (candidateSession && candidateSession !== announcedSession) {
      announcedSession = candidateSession;
      push({ type: "session", id: candidateSession });
    }
    const type = String(message.type ?? "");
    if (type === "system" && message.subtype === "init" && Array.isArray(message.slash_commands)) {
      const commands = (message.slash_commands as unknown[])
        .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
        .map((name) => ({ name: name.replace(/^\/+/, "").trim(), description: "", source: "discovered" as const }));
      if (commands.length > 0) {
        rememberDiscoveredCommands("codebuddy", commands);
        push({ type: "commands", commands });
      }
      return;
    }

    // Partial SSE-style deltas (with --include-partial-messages).
    if (type === "stream_event" || type === "content_block_delta") {
      const event = (message.event as Record<string, unknown> | undefined) ?? message;
      const delta = event.delta as Record<string, unknown> | undefined;
      // A thinking block becomes one row when it ends, ahead of the reply it led to.
      if (delta?.type === "thinking_delta") {
        if (typeof delta.thinking === "string") {
          if (!activeThinkingId) activeThinkingId = `thinking-${++thinkingCount}`;
          thinkingText += delta.thinking;
          const now = Date.now();
          if (thinkingText.trim() && (lastThinkingPushAt === 0 || now - lastThinkingPushAt >= 80 || delta.thinking.includes("\n"))) {
            lastThinkingPushAt = now;
            const step = thinkingStep(activeThinkingId, thinkingText, "running");
            if (step) push(step);
          }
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
      const text =
        (typeof delta?.text === "string" && delta.text) ||
        (typeof (event as { text?: string }).text === "string" && (event as { text?: string }).text) ||
        "";
      if (text) {
        streamedText = true;
        const piece = needParaBreak && sawAnyText && !/^\s/.test(text) ? `\n\n${text}` : text;
        needParaBreak = false;
        if (text.trim()) sawAnyText = true;
        push({ type: "delta", text: piece });
      }
      return;
    }

    if (type === "assistant") {
      const msg = message.message as { content?: unknown } | undefined;
      const content = msg?.content;
      // The finished message repeats text the partial deltas already streamed.
      if (typeof content === "string" && content) {
        if (!streamedText) push({ type: "delta", text: content });
        return;
      }
      if (Array.isArray(content)) {
        for (const part of content) {
          if (!part || typeof part !== "object") continue;
          const block = part as { type?: string; text?: string; thinking?: string; name?: string; id?: string; input?: unknown };
          // Without partial messages the finished message is the only place thinking shows up.
          if (block.type === "thinking" && thinkingCount === 0 && typeof block.thinking === "string") {
            const step = thinkingStep(`thinking-${++thinkingCount}`, block.thinking);
            if (step) push(step);
          }
          if (!own && block.type === "text" && SIGNED_OUT.test(block.text ?? "")) {
            finish("WorkBuddy is not signed in on this machine. Sign in to WorkBuddy, or add your own API in Settings → Model API.");
            return;
          }
          if (!streamedText && block.type === "text" && typeof block.text === "string" && block.text) {
            push({ type: "delta", text: block.text });
          }
          if (block.type === "tool_use") {
            if (sawAnyText) needParaBreak = true;
            const id = String(block.id ?? block.name ?? "tool");
            const name = String(block.name ?? "tool");
            activeTools.set(id, { name, input: block.input });
            const detail = block.input !== undefined ? JSON.stringify({ arguments: block.input }).slice(0, 4_000) : undefined;
            push({
              type: "step",
              id,
              kind: "tool",
              title: name,
              ...(detail ? { detail } : {}),
              status: "running",
            });
          }
        }
      }
      return;
    }

    if (type === "user") {
      const msg = message.message as { content?: unknown } | undefined;
      const content = msg?.content;
      if (Array.isArray(content)) {
        for (const part of content) {
          if (!part || typeof part !== "object") continue;
          const block = part as { type?: string; tool_use_id?: string; name?: string; is_error?: boolean; content?: unknown };
          if (block.type === "tool_result") {
            const id = String(block.tool_use_id ?? block.name ?? "tool");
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
              title: remembered?.name ?? String(block.name ?? "tool"),
              ...(detail ? { detail } : {}),
              status: block.is_error ? "error" : "done",
            });
          }
        }
      }
      return;
    }

    if (type === "result") {
      clearTimeout(timer);
      const used = message.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | undefined;
      if (used) {
        const read = count(used.cache_read_input_tokens);
        const write = count(used.cache_creation_input_tokens);
        // WorkBuddy does not say whether input_tokens includes the cache. Read as Anthropic's
        // split (input excludes it) only when the cache count could not fit inside it.
        const split = read + write > count(used.input_tokens);
        push({ type: "usage", usage: usageTotal().add({ input: split ? used.input_tokens : count(used.input_tokens) - read - write, output: used.output_tokens, cacheRead: read, cacheWrite: write }) });
      }
      if (message.is_error || message.subtype === "error") {
        const err =
          (typeof message.error === "string" && message.error) ||
          (typeof message.result === "string" && message.result) ||
          "WorkBuddy reported an error.";
        finish(err);
        return;
      }
      finish();
      return;
    }

    if (type === "error") {
      const err =
        (typeof message.error === "string" && message.error) ||
        (typeof message.message === "string" && message.message) ||
        "WorkBuddy reported an error.";
      finish(err);
    }
  }

  const onAbort=()=>{clearTimeout(timer);finish("The turn was cancelled.");};
  input.signal?.addEventListener("abort",onAbort,{once:true});
  if (input.signal?.aborted) {
    clearTimeout(timer);
    finish("The turn was cancelled.");
  }

  try {
  while (true) {
    while (queue.length > 0) {
      const event = queue.shift()!;queuedBytes-=Buffer.byteLength(JSON.stringify(event));if(queuedBytes<256*1024)child?.stdout?.resume();
      yield event;
      if (event.type === "done" || event.type === "error") {
        clearTimeout(timer);
        unsubscribe();
        killProcessTree(child);
        return;
      }
    }
    if (finished && queue.length === 0) {
      clearTimeout(timer);
      unsubscribe();
      return;
    }
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
    wake = null;
  }
  } finally {clearTimeout(timer);unsubscribe();input.signal?.removeEventListener("abort",onAbort);killProcessTree(child);removeConfig();queue.length=0;}

}
