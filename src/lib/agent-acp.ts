import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { newApprovalRequestId, subscribeToolApprovals, waitForAgentApproval } from "@/lib/agent-sessions";
import { expandPromptSlashCommand, extractTurnSlashCommand, replaceTurnUserMessage } from "@/lib/harness/commands";
import { rememberDiscoveredCommands } from "@/lib/harness/discover-commands";
import { findHarnessBinary } from "@/lib/harness/detect-bin";
import { killProcessTree, sanitizedHarnessEnv } from "@/lib/harness/safe-fs";
import type { ApprovalRequest, HarnessId, TurnEvent, TurnInput } from "@/lib/harness/types";
import type { TurnLog } from "@/lib/harness/turn-log";
import { thinkingStep } from "@/lib/harness/thinking";

const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

// #79: one adapter for agents that speak the Agent Client Protocol (JSON-RPC over stdio).
// It maps ACP sessions and permission requests onto the same TurnEvent and approval cards
// the five hand-written harnesses use, so the Agent tab does not need a new path.

const TURN_TIMEOUT_MS = 300_000;

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: Record<string, unknown>;
};
type JsonRpcResponse = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
  params?: Record<string, unknown>;
};

function acpMcpServers(input: TurnInput): Record<string, unknown>[] {
  if (!input.mcp) return [];
  return [
    {
      type: "stdio",
      name: "tacos",
      command: input.mcp.command,
      args: input.mcp.args,
      env: Object.entries(input.mcp.env ?? {}).map(([name, value]) => ({ name, value })),
    },
  ];
}

/**
 * How to start one ACP agent. The generic entry reads TACOS_ACP_BIN and starts it bare; a built-in
 * harness such as agy names its binary and subcommand, and may set things up on the new session.
 */
export type AcpLaunch = {
  harnessId?: HarnessId;
  binary: string;
  args: string[];
  label: string;
  /** The brief already sits in a file the agent reads (decision 8): send only the message. */
  briefInFile?: boolean;
  /** Mode set right after the session opens, so the agent's own global setting cannot skip asking. */
  mode?: string;
  /** Answers the agent's own permission request without a card; TaCos's tool route asks for these. */
  autoAllow?: (toolCall: Record<string, unknown>) => boolean;
};

function promptText(input: TurnInput, launch: AcpLaunch | null, resumed: boolean): string {
  // A loaded session already holds the brief and what it saw; it gets only what it missed.
  const raw =
    resumed && input.prompt.resumeBody !== undefined
      ? input.prompt.resumeBody.trim() || "Hello"
      : launch?.briefInFile
        ? input.prompt.body?.trim() || "Hello"
        : (() => {
            const system = input.prompt.system?.trim() ?? "";
            const body = input.prompt.body?.trim() ?? "";
            return system && body ? `${system}\n\n${body}` : body || system;
          })();
  if (!launch?.harnessId || launch.harnessId === "acp") {
    const parsed = extractTurnSlashCommand(raw);
    const expanded = parsed ? expandPromptSlashCommand(parsed, ["review"]) : null;
    if (expanded) return replaceTurnUserMessage(raw, expanded);
  }
  return raw;
}

function permissionOption(options: unknown): { allow: string | null; deny: string | null } {
  const list = Array.isArray(options) ? options : [];
  let allow: string | null = null;
  let allowOnce: string | null = null;
  let deny: string | null = null;
  let denyOnce: string | null = null;
  const allowRe = /\b(?:allow|approve|accept|proceed|yes)\b/;
  const denyRe = /\b(?:reject|deny|decline|cancel|no|block|forbid)\b/;
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const option = raw as { optionId?: unknown; name?: unknown; kind?: unknown };
    const id = typeof option.optionId === "string" ? option.optionId : "";
    if (!id) continue;
    const kind = String(option.kind ?? "").toLowerCase().trim();
    const name = String(option.name ?? "").toLowerCase().trim();
    // Explicit ACP kind always takes priority over free-text names.
    if (kind === "reject_once") { denyOnce ??= id; continue; }
    if (kind === "reject_always" || kind === "reject") { deny ??= id; continue; }
    if (kind === "allow_once") { allowOnce ??= id; continue; }
    if (kind === "allow_always" || kind === "allow") { allow ??= id; continue; }
    const isDeny = denyRe.test(kind) || denyRe.test(name);
    const isAllow = allowRe.test(kind) || allowRe.test(name);
    // Ambiguous options matching both allow & deny are never selected as allow.
    if (isDeny && !deny) deny = id;
    else if (isAllow && !isDeny && !allow) allow = id;
  }
  return { allow: allowOnce ?? allow, deny: denyOnce ?? deny };
}

export async function* openAcpTurn(input: TurnInput, log?: TurnLog, launch: AcpLaunch | null = null): AsyncGenerator<TurnEvent> {
  const binary = launch?.binary ?? ((process.env.TACOS_ACP_BIN ?? "").trim() || findHarnessBinary("acp") || "");
  const label = launch?.label ?? "ACP agent";
  if (!binary) {
    yield { type: "error", message: launch ? `${label} is not installed on this machine.` : "No ACP agent is configured. Set TACOS_ACP_BIN to an ACP-compatible command." };
    yield { type: "done" };
    return;
  }

  const queue: TurnEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  let failure: string | null = null;
  let child: ChildProcess | null = null;
  let stderr = "";
  let sessionId = "";
  let resumed = false;
  let triedNew = false;
  // session/load replays the old conversation as updates; only the prompt's own updates are this reply.
  let prompting = false;

  const push = (event: TurnEvent) => {
    queue.push(event);
    wake?.();
  };
  // Subscribe to TaCos MCP tool approval cards published by /api/agent/tools in local mode.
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
      push({ type: "approval_done", requestId: card.requestId, decision: raw === "accept" ? "allow" : "deny" });
    });
  });
  // Thinking arrives in chunks; it becomes one row when something else follows it.
  let thought = "";
  let thoughts = 0;
  const flushThought = () => {
    const step = thinkingStep(`thought-${++thoughts}`, thought);
    thought = "";
    if (step) push(step);
  };
  const finish = (error?: string) => {
    if (finished) return;
    flushThought();
    finished = true;
    unsubscribe();
    if (error) failure = error;
    wake?.();
  };

  try {
    const childEnv = sanitizedHarnessEnv(process.env);
    if (input.proxy) {
      for (const key of PROXY_KEYS) childEnv[key] = input.proxy;
    }
    child = spawn(binary, launch?.args ?? [], {
      cwd: input.cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (err) {
    unsubscribe();
    yield { type: "error", message: err instanceof Error ? err.message : "Could not start the ACP agent." };
    yield { type: "done" };
    return;
  }

  const send = (message: unknown) => {
    try {
      child?.stdin?.write(`${JSON.stringify(message)}\n`);
    } catch {
      /* already closed */
    }
  };

  const request = (id: number, method: string, params?: Record<string, unknown>) => {
    const message: JsonRpcRequest = { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) };
    send(message);
  };

  const timer = setTimeout(() => finish("The ACP agent took longer than its time limit."), input.timeoutMs ?? TURN_TIMEOUT_MS);
  const onAbort = () => {
    if (sessionId) send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    finish("The turn was cancelled.");
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });
  if (input.signal?.aborted) onAbort();

  if (child.stdout) {
    child.stdout.setEncoding("utf8");
    let buffer = "";
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) handle(line);
        if (finished && queue.length === 0) break;
        index = buffer.indexOf("\n");
      }
    });
  }
  if (child.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
      if (log) {
        child?.stderr?.pause();
        void log.write(chunk).finally(() => child?.stderr?.resume());
      }
    });
  }
  child.on("error", (err) => finish(err.message));
  child.on("exit", (code) => {
    if (!finished) finish(stderr.trim() ? stderr.trim().split("\n").slice(-3).join(" ") : `ACP agent exited with code ${code ?? "unknown"}.`);
  });

  const answerPermission = (id: number | string, params: Record<string, unknown>) => {
    const toolCall = (params.toolCall ?? {}) as { title?: string; toolCallId?: string; kind?: string };
    if (launch?.autoAllow?.(params.toolCall && typeof params.toolCall === "object" ? params.toolCall as Record<string, unknown> : {})) {
      const { allow } = permissionOption(params.options);
      send({ jsonrpc: "2.0", id, result: allow ? { outcome: { outcome: "selected", optionId: allow } } : { outcome: { outcome: "cancelled" } } });
      return;
    }
    const requestId = newApprovalRequestId();
    const options = permissionOption(params.options);
    const card: ApprovalRequest = {
      requestId,
      tool: toolCall.kind ? `acp.${toolCall.kind}` : "acp.tool",
      message: toolCall.title ? `Allow ${toolCall.title}?` : "Allow this agent action?",
      params: params.toolCall,
    };
    const waiting = input.waitForApproval(card);
    push({
      type: "approval",
      requestId: card.requestId,
      tool: card.tool,
      message: card.message,
      description: card.description,
      params: card.params,
    });
    void waiting.then((decision) => {
      if (finished) return;
      const allow = decision === "allow" || decision === "allow_turn";
      const optionId = allow ? options.allow : options.deny;
      if (optionId) {
        send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId } } });
      } else {
        send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } });
      }
      push({ type: "approval_done", requestId, decision });
    });
  };

  const sendPrompt = () => {
    prompting = true;
    const blocks: Record<string, unknown>[] = [{ type: "text", text: promptText(input, launch, resumed) }];
    for (const image of input.images ?? []) {
      try {
        blocks.push({
          type: "image",
          mimeType: image.mime,
          data: fs.readFileSync(image.path).toString("base64"),
        });
      } catch {
        // Ignore unreadable image file rather than failing the whole prompt.
      }
    }
    request(3, "session/prompt", { sessionId, prompt: blocks });
  };
  // The generic entry has no model list, so only a built-in harness picks one.
  const afterMode = () => {
    if (launch && input.model) request(5, "session/set_model", { sessionId, modelId: input.model });
    else sendPrompt();
  };

  const handle = (line: string) => {
    let message: JsonRpcResponse;
    try {
      message = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }
    // The agent asks the client for permission.
    if (message.method === "session/request_permission" && message.id !== undefined && message.id !== null) {
      answerPermission(message.id, message.params ?? {});
      return;
    }
    if (message.method === "session/update") {
      const params = message.params ?? {};
      const update = (params.update ?? {}) as {
        sessionUpdate?: string;
        availableCommands?: Array<{ name?: string; description?: string; input?: { hint?: string } }>;
        content?: { type?: string; text?: string };
        title?: string;
        kind?: string;
        status?: string;
        toolCallId?: string;
        usage?: { inputTokens?: number; outputTokens?: number };
      };
      const kind = update.sessionUpdate ?? "";
      // Handshake-phase command updates arrive before `prompting` is true; capture them instead of dropping.
      if (kind === "available_commands_update" && Array.isArray(update.availableCommands)) {
        const commands = update.availableCommands
          .filter((cmd) => typeof cmd?.name === "string" && cmd.name.trim())
          .map((cmd) => ({
            name: String(cmd.name).replace(/^\/+/, "").trim(),
            description: typeof cmd.description === "string" ? cmd.description : "",
            ...(typeof cmd.input?.hint === "string" ? { argumentHint: cmd.input.hint } : {}),
            source: "discovered" as const,
          }));
        if (commands.length > 0) {
          rememberDiscoveredCommands(launch?.harnessId ?? "acp", commands);
          push({ type: "commands", commands });
        }
        return;
      }
      if (!prompting) return;
      if (kind === "agent_thought_chunk") {
        if (typeof update.content?.text === "string") thought += update.content.text;
        return;
      }
      flushThought();
      if (kind === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
        push({ type: "delta", text: update.content.text });
        return;
      }
      if (kind === "tool_call" || kind === "tool_call_update") {
        const raw = update as Record<string, unknown>;
        const detailObj: Record<string, unknown> = {};
        if (raw.rawInput !== undefined) detailObj.arguments = raw.rawInput;
        if (raw.rawOutput !== undefined) detailObj.output = typeof raw.rawOutput === "string" ? raw.rawOutput.slice(0, 8_000) : raw.rawOutput;
        else if (update.content?.text) detailObj.output = update.content.text.slice(0, 8_000);
        const detail = Object.keys(detailObj).length > 0 ? JSON.stringify(detailObj).slice(0, 8_000) : undefined;
        push({
          type: "step",
          id: String(update.toolCallId ?? update.title ?? "tool"),
          kind: "tool",
          title: String(update.title ?? update.kind ?? "tool"),
          ...(detail ? { detail } : {}),
          status:
            update.status === "failed"
              ? "error"
              : update.status === "completed"
                ? "done"
                : "running",
        });
        return;
      }
      if (kind === "usage" && update.usage) {
        push({
          type: "usage",
          usage: {
            inputTokens: Math.max(0, Number(update.usage.inputTokens) || 0),
            outputTokens: Math.max(0, Number(update.usage.outputTokens) || 0),
            cachedTokens: 0,
            reasoningTokens: 0,
          },
        });
      }
      return;
    }
    if (message.id === 1) {
      if (message.error) return finish(message.error.message ?? "ACP initialize failed.");
      const version = Number(message.result?.protocolVersion ?? 1);
      if (!launch) push({ type: "step", id: "acp-init", kind: "info", title: `ACP agent ready (protocol ${version})`, status: "done" });
      if (input.nativeSessionId) {
        request(2, "session/load", {
          sessionId: input.nativeSessionId,
          cwd: input.cwd,
          mcpServers: acpMcpServers(input),
        });
      } else {
        request(2, "session/new", { cwd: input.cwd, mcpServers: acpMcpServers(input) });
      }
      return;
    }
    if (message.id === 2) {
      if (message.error && input.nativeSessionId && !triedNew) {
        // A stale ACP session starts a new one instead of failing the turn.
        triedNew = true;
        request(2, "session/new", { cwd: input.cwd, mcpServers: acpMcpServers(input) });
        return;
      }
      if (message.error) return finish(message.error.message ?? "ACP agent could not open a session.");
      // session/load answers without an id: the session is the one asked for.
      resumed = Boolean(input.nativeSessionId) && !triedNew;
      const id = message.result?.sessionId ?? message.result?.session ?? (resumed ? input.nativeSessionId : undefined);
      if (typeof id !== "string" || !id) return finish("ACP agent did not name a session.");
      sessionId = id;
      push({ type: "session", id });
      if (launch?.mode) request(4, "session/set_mode", { sessionId, modeId: launch.mode });
      else afterMode();
      return;
    }
    if (message.id === 4) {
      // Without the mode the agent would follow its owner's global setting and might not ask.
      if (message.error) return finish(`${label} could not switch to asking first: ${message.error.message ?? "unknown error"}`);
      afterMode();
      return;
    }
    if (message.id === 5) {
      if (message.error) return finish(`${label} does not offer the model ${input.model}: ${message.error.message ?? "unknown error"}`);
      sendPrompt();
      return;
    }
    if (message.id === 3) {
      if (message.error) return finish(message.error.message ?? "ACP agent returned an error.");
      const stop = message.result?.stopReason;
      if (stop === "cancelled") return finish("The turn was cancelled.");
      return finish();
    }
  };

  request(1, "initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
  });

  try {
    while (!finished || queue.length > 0) {
      while (queue.length > 0) {
        const event = queue.shift()!;
        yield event;
        if (event.type === "done" || event.type === "error") {
          clearTimeout(timer);
          return;
        }
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
        // finish() may have run between the queue check and this assignment.
        if (finished && queue.length === 0) resolve();
      });
      wake = null;
    }
    if (failure) yield { type: "error", message: failure };
    else yield { type: "done" };
  } finally {
    unsubscribe();
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
    killProcessTree(child);
  }
}
