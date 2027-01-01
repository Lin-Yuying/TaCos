/**
 * Pi coding-agent turn (H-P4-21).
 * Mounts the TaCos MCP shim. Write cards are mediated in /api/agent/tools (no Pi elicitation).
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { subscribeToolApprovals, waitForAgentApproval } from "@/lib/agent-sessions";
import { findHarnessBinary } from "../detect-bin";
import { wrapSandboxedSpawn } from "../sandbox";
import { thinkingStep } from "../thinking";
import { ownEndpoint, type OwnEndpoint } from "../own-endpoint";
import type { TurnEvent, TurnInput } from "../types";
import type { TurnLog } from "../turn-log";
import { writeBriefFile } from "../brief-file";
import { expandPromptSlashCommand, extractTurnSlashCommand, replaceTurnUserMessage } from "../commands";
import { assertNoSymlinkUnder, killProcessTree, mkdirNoFollow, sanitizedHarnessEnv, writeFileNoFollow } from "../safe-fs";
import { usageTotal } from "../usage";

const TURN_TIMEOUT_MS = 300_000;
const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

function buildEnv(
  proxy: string | undefined,
  agentDir: string,
  mcpEnv: Record<string, string>,
  keys?: Record<string, string>
): NodeJS.ProcessEnv {
  // Keep mcpEnv for Pi subprocess compatibility (scripts/check-runner.ts fakePi reads it); strip secrets/vendor keys.
  const env: NodeJS.ProcessEnv = sanitizedHarnessEnv(process.env, { ...mcpEnv, ...keys, PI_CODING_AGENT_DIR: agentDir });
  if (proxy) {
    for (const key of PROXY_KEYS) env[key] = proxy;
  }
  return env;
}

function writeMcpConfig(
  cwd: string,
  agentDir: string,
  mcp: NonNullable<TurnInput["mcp"]>
): string {
  const target = path.join(agentDir, "mcp.json");
  const config = {
    mcpServers: {
      tacos: {
        command: mcp.command,
        args: mcp.args,
        env: mcp.env ?? {},
        exposure: "direct",
        description: "TaCos project tools for this Agent turn.",
      },
    },
  };
  writeFileNoFollow(cwd, target, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return target;
}

// A turn runs on its own agent dir so its MCP config stays out of the user's, but Pi reads
// sign-ins and models from that dir too. It gets only the viewer's own API: this machine's
// login must not answer and bill instead.
function writeOwnModels(cwd: string, agentDir: string, own: OwnEndpoint | null): void {
  const target = assertNoSymlinkUnder(cwd, path.join(agentDir, "models.json"));
  const authPath = assertNoSymlinkUnder(cwd, path.join(agentDir, "auth.json"));
  fs.rmSync(/* turbopackIgnore: true */ authPath, { force: true });
  fs.rmSync(/* turbopackIgnore: true */ target, { force: true });
  if (!own) return;
  // Names the variable, never the key: Pi reads the value from this turn's environment.
  const provider = {
    baseUrl: own.endpoint.baseUrl,
    api: "openai-completions",
    apiKey: `$${own.endpoint.envVar}`,
    models: own.endpoint.models.map((id) => ({ id })),
  };
  writeFileNoFollow(cwd, target, `${JSON.stringify({ providers: { [own.endpoint.id]: provider } }, null, 2)}\n`, { mode: 0o600 });
}

/** The raw text stays in the turn log; it can quote part of the key. */
export function explainPiError(message: string): string {
  if (/^401\b|authentication fails|invalid.*api key|api key.*invalid|unauthorized/i.test(message)) {
    return "The provider rejected the API key for this model. Replace it in Settings → Model API, or pick another model.";
  }
  return message;
}

export async function* openPiTurn(input: TurnInput, log?: TurnLog): AsyncGenerator<TurnEvent> {
  const binary = findHarnessBinary("pi");
  if (!binary) {
    yield { type: "error", message: "Pi is not installed on this machine." };
    yield { type: "done" };
    return;
  }

  // Keep Pi's runtime agent dir (sessions/models/mcp) outside input.cwd so `git clean -fd`
  // inside a repo never destroys Pi's active session file mid-turn or pollutes `git status`.
  const agentRoot = path.join(os.tmpdir(), "tacos-pi-agent");
  fs.mkdirSync(agentRoot, { recursive: true, mode: 0o700 });
  const key = crypto.createHash("sha256").update(`${input.cwd}:${input.sessionId}`).digest("hex").slice(0, 16);
  const agentDir = path.join(agentRoot, key);
  mkdirNoFollow(agentRoot, agentDir, 0o700);
  const mcpFile = input.mcp
    ? writeMcpConfig(agentRoot, agentDir, input.mcp)
    : (() => {
        const target = path.join(agentDir, "mcp.json");
        writeFileNoFollow(agentRoot, target, `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`, { mode: 0o600 });
        return target;
      })();
  const own = ownEndpoint(input);
  writeOwnModels(agentRoot, agentDir, own);
  // Decision 8: Pi reads the brief from AGENTS.md in its working directory.
  writeBriefFile(input.cwd, "pi", input.prompt.system);

  const sessionDir = path.join(agentDir, "sessions");
  mkdirNoFollow(agentRoot, sessionDir, 0o700);
  const rawPromptText =
    input.nativeSessionId && input.prompt.resumeBody !== undefined
      ? input.prompt.resumeBody
      : input.prompt.body;
  const parsedCmd = extractTurnSlashCommand(rawPromptText);
  const expandedCmd = parsedCmd ? expandPromptSlashCommand(parsedCmd, ["plan", "review", "status"]) : null;
  const promptText = expandedCmd ? replaceTurnUserMessage(rawPromptText, expandedCmd) : rawPromptText;
  const args = [
    "--print",
    "--mode",
    "json",
    ...(input.readOnly ? ["--no-session", "--no-builtin-tools"] : ["--session-dir", sessionDir]),
    ...(input.nativeSessionId && !input.readOnly ? ["--session", input.nativeSessionId] : []),
    // Pi takes skill folders on the command line.
    ...(input.skillDirs ?? []).flatMap((dir) => ["--skill", dir]),
    ...(input.images ?? []).map((image) => `@${image.path}`),
    "--",
    promptText,
  ];
  // Pi's ids are provider/model, and the model part may itself contain a slash.
  if (input.model) {
    const slash = input.model.indexOf("/");
    if (slash > 0) args.unshift("--provider", input.model.slice(0, slash), "--model", input.model.slice(slash + 1));
    else args.unshift("--model", input.model);
  }
  if (input.effort) {
    args.unshift("--thinking", input.effort);
  }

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
    // tools/route also waits on this requestId. answerAgentApproval notifies every waiter.
    void waitForAgentApproval(card.requestId, { signal: input.signal }).then((raw) => {
      const decision = raw === "accept" ? "allow" : "deny";
      push({ type: "approval_done", requestId: card.requestId, decision });
    });
  });

  let child: ChildProcess | null = null;
  let finished = false;
  let stderr = "";
  let turnError: string | null = null;
  let thinkingCount = 0;
  let activeThinkingId = "";
  let thinkingText = "";
  let lastThinkingPushAt = 0;
  let streamedThinkingInMessage = false;
  let sawAnyText = false;
  let needParaBreak = false;
  const activeTools = new Map<string, { kind: "command" | "tool"; title: string; args?: unknown }>();
  const usage = usageTotal();

  const flushThinking = (explicitContent?: string) => {
    const body = typeof explicitContent === "string" && explicitContent.trim() ? explicitContent : thinkingText;
    if (!body.trim()) {
      thinkingText = "";
      activeThinkingId = "";
      lastThinkingPushAt = 0;
      return;
    }
    const id = activeThinkingId || `thinking-${++thinkingCount}`;
    const step = thinkingStep(id, body, "done");
    thinkingText = "";
    activeThinkingId = "";
    lastThinkingPushAt = 0;
    if (step) {
      streamedThinkingInMessage = true;
      push(step);
    }
  };

  const extractToolOutput = (result: unknown): string | undefined => {
    if (typeof result === "string") return result.slice(0, 32_000);
    if (!result || typeof result !== "object") return undefined;
    const rec = result as { content?: unknown; text?: unknown; output?: unknown };
    if (typeof rec.output === "string") return rec.output.slice(0, 32_000);
    if (typeof rec.text === "string") return rec.text.slice(0, 32_000);
    if (Array.isArray(rec.content)) {
      const joined = rec.content
        .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
        .filter(Boolean)
        .join("\n");
      if (joined) return joined.slice(0, 32_000);
    }
    try {
      return JSON.stringify(result).slice(0, 32_000);
    } catch {
      return undefined;
    }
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
      extraReadPaths: [agentDir],
      extraReadFiles: input.mcp?.args[0] ? [input.mcp.args[0]] : [],
    });
    child = spawn(launch.command, launch.args, {
      cwd: input.cwd,
      env: buildEnv(input.proxy, agentDir, input.mcp?.env ?? {}, own ? { [own.endpoint.envVar]: own.key } : undefined),
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    finish(err instanceof Error ? err.message : "Could not start Pi.");
  }

  const timer = setTimeout(() => finish("Pi took longer than its time limit."), input.timeoutMs ?? TURN_TIMEOUT_MS);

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
    finish("Pi did not provide a stream.");
  }

  if (child?.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
      if(log){child?.stderr?.pause();void log?.write(chunk).finally(()=>child?.stderr?.resume());}
    });
  }

  child?.on("error", (err) => finish(`Could not start Pi: ${err.message}`));
  child?.on("exit", (code) => {
    if (!finished) {
      const detail = stderr.trim()
        ? stderr.trim().split("\n").slice(-3).join(" ")
        : `Pi exited with code ${code ?? "unknown"}.`;
      finish(detail);
    }
  });

  let announcedSession = input.nativeSessionId ?? "";
  function handleLine(line: string) {
    let message: {
      type?: string;
      sessionId?: string;
      session_id?: string;
      id?: string;
      assistantMessageEvent?: { type?: string; delta?: unknown; content?: unknown };
      toolCallId?: string;
      toolName?: string;
      args?: unknown;
      result?: unknown;
      isError?: boolean;
      aborted?: boolean;
      message?: {
        role?: string;
        stopReason?: string;
        errorMessage?: string;
        content?: unknown;
      };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const candidateSession =
      (message.type === "session" && typeof message.id === "string" && message.id) ||
      (typeof message.sessionId === "string" && message.sessionId) ||
      (typeof message.session_id === "string" && message.session_id) ||
      "";
    if (candidateSession && candidateSession !== announcedSession) {
      announcedSession = candidateSession;
      push({ type: "session", id: candidateSession });
    }
    if (message.type === "message_start" && message.message?.role === "assistant") {
      streamedThinkingInMessage = false;
      thinkingText = "";
      activeThinkingId = "";
      lastThinkingPushAt = 0;
      return;
    }
    if (message.type === "message_update") {
      const ev = message.assistantMessageEvent;
      if (ev?.type === "thinking_delta" && typeof ev.delta === "string" && ev.delta) {
        if (!activeThinkingId) activeThinkingId = `thinking-${++thinkingCount}`;
        thinkingText += ev.delta;
        streamedThinkingInMessage = true;
        const now = Date.now();
        if (thinkingText.trim() && (lastThinkingPushAt === 0 || now - lastThinkingPushAt >= 80 || ev.delta.includes("\n"))) {
          lastThinkingPushAt = now;
          const step = thinkingStep(activeThinkingId, thinkingText, "running");
          if (step) push(step);
        }
        return;
      }
      if (ev?.type === "thinking_end") {
        flushThinking(typeof ev.content === "string" ? ev.content : undefined);
        return;
      }
      if (ev?.type === "text_start") {
        if (thinkingText) flushThinking();
        return;
      }
      if (ev?.type === "text_delta") {
        if (thinkingText) flushThinking();
        const delta = ev.delta;
        if (typeof delta === "string" && delta) {
          const piece = needParaBreak && !delta.startsWith("\n") ? `\n\n${delta}` : delta;
          needParaBreak = false;
          if (delta.trim()) sawAnyText = true;
          push({ type: "delta", text: piece });
        }
        return;
      }
      return;
    }
    if (message.type === "tool_execution_start") {
      if (thinkingText) flushThinking();
      if (sawAnyText) needParaBreak = true;
      const id = String(message.toolCallId ?? message.toolName ?? "tool");
      const toolName = String(message.toolName ?? "tool");
      const argsObj = message.args && typeof message.args === "object" && !Array.isArray(message.args)
        ? (message.args as Record<string, unknown>)
        : null;
      const command = toolName === "bash" && typeof argsObj?.command === "string" ? argsObj.command.trim() : "";
      const kind: "command" | "tool" = command ? "command" : "tool";
      const title = command || toolName;
      activeTools.set(id, { kind, title, args: message.args });
      push({
        type: "step",
        id,
        kind,
        title,
        ...(argsObj ? { detail: JSON.stringify(command ? { command } : { arguments: argsObj }) } : {}),
        status: "running",
      });
      return;
    }
    if (message.type === "tool_execution_end") {
      const id = String(message.toolCallId ?? message.toolName ?? "tool");
      const remembered = activeTools.get(id);
      activeTools.delete(id);
      const kind = remembered?.kind ?? "tool";
      const title = remembered?.title ?? String(message.toolName ?? "tool");
      const output = extractToolOutput(message.result);
      const detailObj: Record<string, unknown> = {};
      if (remembered?.args && typeof remembered.args === "object" && !Array.isArray(remembered.args)) {
        if (kind === "command") detailObj.command = title;
        else detailObj.arguments = remembered.args;
      }
      if (output) detailObj.output = output;
      push({
        type: "step",
        id,
        kind,
        title,
        ...(Object.keys(detailObj).length > 0 ? { detail: JSON.stringify(detailObj) } : {}),
        status: message.isError ? "error" : "done",
      });
      return;
    }
    if (message.type === "message_end" && message.message?.role === "assistant") {
      // pi-ai's Usage: input excludes cache reads and writes; one per model call.
      const used = (message.message as { usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; reasoning?: number } }).usage;
      if (used) push({ type: "usage", usage: usage.add(used) });
      if (thinkingText) flushThinking();
      if (!streamedThinkingInMessage) {
        const blocks = Array.isArray(message.message.content) ? message.message.content : [];
        for (const block of blocks as { type?: string; thinking?: unknown }[]) {
          if (block.type !== "thinking" || typeof block.thinking !== "string") continue;
          const step = thinkingStep(`thinking-${++thinkingCount}`, block.thinking);
          if (step) push(step);
        }
      }
      return;
    }
    // Pi retries by itself, so only the last turn's outcome counts. It still settles normally
    // after giving up; without this a dead provider reads as an empty reply.
    if (message.type === "turn_end") {
      const ended = message.message;
      turnError = ended?.stopReason === "error" ? ended.errorMessage || "Pi reported an error." : null;
      return;
    }
    if (message.type === "agent_settled") {
      clearTimeout(timer);
      finish(turnError ? explainPiError(turnError) : undefined);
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
  } finally {
    clearTimeout(timer);
    unsubscribe();
    input.signal?.removeEventListener("abort", onAbort);
    killProcessTree(child);
    queue.length = 0;
    try { fs.rmSync(/* turbopackIgnore: true */ mcpFile, { force: true }); } catch { /* best effort */ }
  }

}

