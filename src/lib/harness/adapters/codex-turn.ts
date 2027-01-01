/**
 * Codex app-server turn (H-P1-10).
 * Chat deltas, MCP tool steps, and mcpServer/elicitation/request approval keys.
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { subscribeToolApprovals, waitForAgentApproval } from "@/lib/agent-sessions";
import type { ApprovalDecision, TurnEvent, TurnInput, TurnUsage } from "../types";
import type { TurnLog } from "../turn-log";
import { findHarnessBinary } from "../detect-bin";
import { startCodexGateway, type CodexGateway } from "../codex-gateway";
import { ownEndpoint, type OwnEndpoint } from "../own-endpoint";
import { thinkingStep } from "../thinking";
import { writeBriefFile } from "../brief-file";
import { expandPromptSlashCommand, extractTurnSlashCommand, replaceTurnUserMessage } from "../commands";
import { loadCodexCustomPrompt } from "../discover-commands";
import { killProcessTree, sanitizedHarnessEnv, writeFileNoFollow } from "../safe-fs";
import { isolateCodexMcpArgs } from "./codex-ambient-mcp";
import {
  acquireWarmCodex,
  disposeWarmCodexEntry,
  isCodexPoolEnabled,
  parkWarmCodex,
  registerWarmCodex,
  type WarmCodexEntry,
} from "./codex-pool";
import { isOsSandboxSupported, prepareIsolatedCodexHome, wrapSandboxedSpawn } from "../sandbox";

const TURN_TIMEOUT_MS = 300_000;

const ZERO_USAGE: TurnUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0 };

/** One app-server TokenUsageBreakdown (camelCase; snake_case kept for older builds). Input includes the cache. */
function codexBreakdown(raw: Record<string, unknown> | undefined): TurnUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const num = (value: unknown) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
  return {
    inputTokens: num(raw.inputTokens ?? raw.input_tokens ?? raw.prompt_tokens),
    outputTokens: num(raw.outputTokens ?? raw.output_tokens ?? raw.completion_tokens),
    cachedTokens: num(raw.cachedInputTokens ?? raw.cached_input_tokens ?? raw.cached_tokens ?? raw.cachedTokens),
    reasoningTokens: num(raw.reasoningOutputTokens ?? raw.reasoning_output_tokens ?? raw.reasoning_tokens ?? raw.reasoningTokens),
  };
}

function minusUsage(a: TurnUsage, b: TurnUsage): TurnUsage {
  return {
    inputTokens: Math.max(0, a.inputTokens - b.inputTokens),
    outputTokens: Math.max(0, a.outputTokens - b.outputTokens),
    cachedTokens: Math.max(0, a.cachedTokens - b.cachedTokens),
    reasoningTokens: Math.max(0, a.reasoningTokens - b.reasoningTokens),
  };
}

type CodexItem = {
  id?: string;
  type?: string;
  status?: string;
  command?: string;
  cwd?: string;
  aggregatedOutput?: string | null;
  exitCode?: number | null;
  changes?: Array<{ path?: string; kind?: string }>;
  server?: string;
  tool?: string;
  arguments?: unknown;
  result?: unknown;
  error?: unknown;
  query?: string;
  text?: unknown;
  summary?: unknown;
  summary_text?: unknown;
  content?: unknown;
  raw_content?: unknown;
};

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlArray(values: string[]): string {
  return `[${values.map(tomlString).join(", ")}]`;
}

function mcpConfigArgs(mcp: NonNullable<TurnInput["mcp"]>): string[] {
  const overrides = [
    `mcp_servers.tacos.command=${tomlString(mcp.command)}`,
    `mcp_servers.tacos.args=${tomlArray(mcp.args)}`,
  ];
  for (const [key, value] of Object.entries(mcp.env ?? {})) {
    overrides.push(`mcp_servers.tacos.env.${key}=${tomlString(value)}`);
  }
  return overrides.flatMap((override) => ["-c", override]);
}

// Points Codex at this turn's gateway. Names the variable, never the key.
function ownEndpointArgs({ endpoint, model }: OwnEndpoint, gateway: CodexGateway): string[] {
  const provider = `model_providers.${endpoint.id}`;
  return [
    `${provider}.name=${tomlString(endpoint.label)}`,
    `${provider}.base_url=${tomlString(gateway.baseUrl)}`,
    `${provider}.env_key=${tomlString(endpoint.envVar)}`,
    `${provider}.wire_api="responses"`,
    `model_provider=${tomlString(endpoint.id)}`,
    `model=${tomlString(model)}`,
  ].flatMap((override) => ["-c", override]);
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as { message?: unknown }).message === "string") {
    return (value as { message: string }).message;
  }
  return "The agent reported an error.";
}

function stderrTail(stderr: string, fallback: string): string {
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return fallback;
  const errorLine = lines.find((line) => /^(?:[A-Za-z]*Error|FATAL|panic|thread '.*' panicked):/i.test(line));
  if (errorLine) return errorLine.slice(0, 280);
  const meaningful = lines.filter(
    (line) => !/^at\s+/.test(line) && !/^Node\.js\s+v\d/.test(line) && !/^file:\/\/\//.test(line) && !/^\^+$/.test(line)
  );
  const tail = (meaningful.length > 0 ? meaningful : lines).slice(-3).join(" ");
  return (tail || fallback).slice(0, 280);
}

function connectionHint(message: string): string {
  if (!/Reconnecting|disconnected|reset by peer|timed out/i.test(message)) return message;
  return `${message} — Codex could not reach its provider from this server. Check the network, or set a proxy under Settings → Harness.`;
}

function stepStatus(
  status: string | undefined,
  completed: boolean
): NonNullable<Extract<TurnEvent, { type: "step" }>["status"]> {
  if (status === "failed") return "error";
  if (status === "declined") return "denied";
  if (status === "completed") return "done";
  return completed ? "done" : "running";
}

function textParts(value: unknown, separator = "\n\n"): string {
  const parts = Array.isArray(value) ? value : [value];
  return parts
    .map((part: unknown) => {
      if (typeof part === "string") return part;
      const text = part && typeof part === "object" ? (part as { text?: unknown }).text : null;
      return typeof text === "string" ? text : "";
    })
    .filter(Boolean)
    .join(separator);
}

function reasoningText(item: CodexItem): string {
  return textParts(item.summary) || textParts(item.summary_text) || textParts(item.content) || textParts(item.raw_content);
}

function messageText(item: CodexItem): string {
  return typeof item.text === "string" ? item.text : textParts(item.content, "");
}

function reasoningStep(
  id: string,
  text: string,
  status: "running" | "done"
): Extract<TurnEvent, { type: "step" }> {
  const step = thinkingStep(id, text);
  if (step) return { ...step, status };
  // No summary (yet): an untitled step, which the chat leaves out until it has text to show.
  return { type: "step", id, kind: "thinking", title: "", status };
}

function stepFromItem(item: CodexItem, completed: boolean): Extract<TurnEvent, { type: "step" }> | null {
  const id = item.id ?? "";
  if (item.type === "commandExecution") {
    return {
      type: "step",
      id,
      kind: "command",
      title: item.command ?? "Command",
      detail: JSON.stringify({
        cwd: item.cwd ?? null,
        exitCode: item.exitCode ?? null,
        output: (item.aggregatedOutput ?? "").slice(-4000),
      }),
      status: stepStatus(item.status, completed),
    };
  }
  if (item.type === "fileChange") {
    const paths = (item.changes ?? []).map((change) => change.path ?? "").filter(Boolean);
    return {
      type: "step",
      id,
      kind: "file",
      title: paths.length > 0 ? paths.join(", ") : "File change",
      detail: JSON.stringify({ changes: item.changes ?? [] }),
      status: stepStatus(item.status, completed),
    };
  }
  if (item.type === "mcpToolCall") {
    const refused =
      item.status === "failed" && /\brejected\b|\bdenied\b|\bdeclined\b/i.test(errorText(item.error));
    const args = item.arguments && typeof item.arguments === "object" && !Array.isArray(item.arguments)
      ? (item.arguments as Record<string, unknown>)
      : null;
    const rawTool = typeof item.tool === "string" ? item.tool : "tool";
    const isWrappedCall = rawTool === "call_tool" && typeof args?.name === "string" && Boolean(args.name.trim());
    const innerTool = isWrappedCall ? String(args!.name).trim() : rawTool;
    const innerArgs = isWrappedCall
      ? (args?.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments) ? args.arguments : {})
      : (item.arguments ?? null);
    return {
      type: "step",
      id,
      kind: "tool",
      title: `${item.server ?? "mcp"}.${innerTool}`,
      detail: JSON.stringify({
        arguments: innerArgs,
        result: item.result ?? null,
        error: item.error ?? null,
      }),
      status: refused ? "denied" : stepStatus(item.status, completed),
    };
  }
  if (item.type === "webSearch") {
    return { type: "step", id, kind: "info", title: `Search: ${item.query ?? ""}`, status: "done" };
  }
  return null;
}

function cliEnv(proxy: string | undefined): NodeJS.ProcessEnv {
  const env = sanitizedHarnessEnv(process.env);
  const value = (proxy ?? "").trim();
  if (value) {
    env.HTTPS_PROXY = value;
    env.HTTP_PROXY = value;
    env.ALL_PROXY = value;
  }
  return env;
}

function toCodexAction(decision: ApprovalDecision): { action: "accept"; content: Record<string, never> } | { action: "decline" } {
  if (decision === "deny") return { action: "decline" };
  return { action: "accept", content: {} };
}

/**
 * Open one Codex app-server turn and yield harness TurnEvent values.
 * Uses mcpServer/elicitation/request for MCP tool approval.
 */
export async function* openCodexTurn(input: TurnInput, log?: TurnLog): AsyncGenerator<TurnEvent> {
  const binary = findHarnessBinary("codex");
  if (!binary) {
    yield { type: "error", message: "Codex is not available on this machine." };
    yield { type: "done" };
    return;
  }

  if (input.signal?.aborted) {
    yield { type: "error", message: "The turn was cancelled." };
    return;
  }
  fs.mkdirSync(input.cwd, { recursive: true });
  // Decision 8: Codex reads the brief from AGENTS.md and keeps its own base instructions.
  writeBriefFile(input.cwd, "codex", input.prompt.system);

  const queue: TurnEvent[] = [];
  let queuedBytes=0;
  let notify: (() => void) | null = null;
  let finished = false;
  let failed: string | null = null;
  let text = "";
  /** The thread's usage before this turn's first request (see thread/tokenUsage/updated). */
  let usageBase: TurnUsage | null = null;
  let lastContextTokens = 0;
  let lastCachedTokens = 0;
  let turnStarted = false;
  let messageItemId: string | undefined;
  let stderr = "";
  let lastError = "";
  let child: ChildProcess | null = null;
  let warmEntry: WarmCodexEntry | null = null;
  let shouldPark = false;
  let timer: NodeJS.Timeout | null = null;
  // #79: true while message id 2 is thread/resume; a missing session falls back to start.
  let resuming = false;
  let submitted = false;
  let threadRequestId = 2;
  let turnRpcId = 3;
  const reasoning = new Map<string, { summary: string; content: string; announced: boolean; lastPushAt: number }>();
  let finalMessage: { id: string; text: string } | null = null;

  const grantFile = input.mcp ? path.join(input.cwd, ".tacos-mcp-grant.json") : null;
  if (input.mcp && grantFile) {
    const grantBody = JSON.stringify({
      url: input.mcp.env?.TACOS_AGENT_URL ?? "",
      token: input.mcp.env?.TACOS_AGENT_TOKEN ?? "",
      timingFile: input.mcp.env?.TACOS_TIMING_FILE ?? "",
      scopeKey: input.sessionId,
    });
    writeFileNoFollow(input.cwd, grantFile, `${grantBody}\n`, { mode: 0o600 });
  }
  const clearGrantFile = () => {
    if (!grantFile) return;
    try {
      writeFileNoFollow(input.cwd, grantFile, '{"token":""}\n', { mode: 0o600 });
    } catch {
      /* cwd may have been cleaned up */
    }
  };

  const push = (event: TurnEvent) => {
    queue.push(event);queuedBytes+=Buffer.byteLength(JSON.stringify(event));
    if(queuedBytes>=1024*1024)child?.stdout?.pause();
    notify?.();
  };

  // TaCos MCP write/delete approvals are mediated in /api/agent/tools and published per thread.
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

  let steers = 0;
  const finish = (error?: string) => {
    if (finished) return;
    finished = true;
    unsubscribe();
    input.onSteer?.(null);
    input.markCodexPhase?.("codex_finished");
    if (timer) clearTimeout(timer);
    if (error) failed = connectionHint(error);
    else if (!text.trim()) failed = lastError ? connectionHint(lastError) : "Codex returned an empty reply.";
    const canPark =
      !failed &&
      !input.signal?.aborted &&
      !input.sharedSandbox &&
      isCodexPoolEnabled() &&
      Boolean(warmEntry?.nativeThreadId) &&
      warmEntry?.proc.exitCode === null;
    if (canPark) {
      shouldPark = true;
    } else if (warmEntry) {
      disposeWarmCodexEntry(warmEntry);
    } else {
      killProcessTree(child);
    }
    notify?.();
  };

  timer = setTimeout(
    () => finish("This work turn took longer than its time limit and was stopped."),
    input.timeoutMs ?? TURN_TIMEOUT_MS
  );

  const own = ownEndpoint(input);
  const effectiveEffort = input.effort || (own ? "medium" : "");
  // When TaCos wraps Codex inside an outer macOS Seatbelt sandbox (`sharedSandbox` on darwin),
  // macOS forbids nested `sandbox-exec` calls inside Codex's shell tool (exit code 71). Passing
  // `danger-full-access` tells Codex to skip its own nested Seatbelt wrapper while TaCos's outer
  // kernel Seatbelt profile strictly confines the entire process tree to `cwd` + `readonlyPaths`.
  const outerOsSandboxed = Boolean(input.sharedSandbox && isOsSandboxSupported());
  const sandbox = input.readOnly
    ? "read-only"
    : outerOsSandboxed
      ? "danger-full-access"
      : input.approval === "full" && !input.sharedSandbox
        ? "danger-full-access"
        : "workspace-write";
  const fingerprint = JSON.stringify({
    binary,
    cwd: input.cwd,
    model: own ? `${own.endpoint.id}/${own.model}` : (input.model ?? ""),
    effort: effectiveEffort,
    sandbox,
    hasMcp: Boolean(input.mcp),
    proxy: input.proxy ?? "",
    ownBase: own?.endpoint.baseUrl ?? "",
    ownKeyHash: own ? crypto.createHash("sha256").update(own.key).digest("hex").slice(0, 12) : "",
  });

  let proc!: ChildProcess;
  let gateway: CodexGateway | null = null;
  let reusedWarm = false;

  const send = (message: unknown) => {
    try {
      if (proc?.stdin?.writable) proc.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      /* process exited */
    }
  };

  const startReasoning = (itemId: unknown) => {
    const id = typeof itemId === "string" ? itemId : "";
    if (!id) return null;
    const state = reasoning.get(id) ?? { summary: "", content: "", announced: false, lastPushAt: 0 };
    if (!state.announced) {
      push(reasoningStep(id, "", "running"));
      state.announced = true;
    }
    reasoning.set(id, state);
    return state;
  };

  const addReasoningDelta = (params: Record<string, unknown>, field: "summary" | "content") => {
    const id = typeof params.itemId === "string" ? params.itemId : "";
    const state = startReasoning(id);
    const delta = params.delta;
    if (!state || typeof delta !== "string" || !delta) return;
    state[field] += delta;
    const liveText = (state.summary || state.content).trim();
    if (!liveText) return;
    const now = Date.now();
    if (state.lastPushAt === 0 || now - state.lastPushAt >= 80 || delta.includes("\n")) {
      state.lastPushAt = now;
      push(reasoningStep(id, liveText, "running"));
    }
  };

  const emitStep = (item: CodexItem, completed: boolean) => {
    if (item.type === "reasoning") {
      const id = item.id ?? "";
      if (!id) return;
      const known = reasoning.get(id);
      const state = known ?? { summary: "", content: "", announced: false, lastPushAt: 0 };
      if (!completed) {
        startReasoning(id);
        return;
      }
      const text = reasoningText(item) || state.summary || state.content;
      if (text.trim() || known?.announced) push(reasoningStep(id, text, "done"));
      reasoning.delete(id);
      return;
    }
    if (completed && (item.type === "agentMessage" || item.type === "agent_message")) {
      const text = messageText(item);
      if (text) finalMessage = { id: item.id ?? "", text };
      return;
    }
    const update = stepFromItem(item, completed);
    if (update) {
      if (update.type === "step" && (update.kind === "tool" || update.kind === "command")) {
        input.markCodexPhase?.("first_tool");
      }
      push(update);
    }
  };

  // Codex asks before an MCP tool. Map elicitation to harness approval keys.
  const answer = (id: number | string, method: string, params: Record<string, unknown>) => {
    if (method !== "mcpServer/elicitation/request") {
      send({ jsonrpc: "2.0", id, result: { decision: "denied" } });
      return;
    }
    const meta = (params._meta ?? {}) as Record<string, unknown>;
    if (meta.codex_approval_kind !== "mcp_tool_call") {
      send({ jsonrpc: "2.0", id, result: { action: "decline" } });
      return;
    }
    // The tool route asks for TaCos's own tools, for every harness. Asking here too means two cards.
    if (params.serverName === "tacos") {
      send({ jsonrpc: "2.0", id, result: { action: "accept", content: {} } });
      return;
    }
    const message = String(params.message ?? "Allow this tool call?");
    const toolName = message.match(/run tool "([^"]+)"/)?.[1] ?? "call";
    // H-P3-19: delete tools always wait for a card, even when approval is Full.
    const forceConfirm = input.neverAutoApproveTools?.includes(toolName);
    if (
      !forceConfirm &&
      (input.autoApproveTools?.includes(toolName) || input.isTurnApproved())
    ) {
      send({ jsonrpc: "2.0", id, result: { action: "accept", content: {} } });
      return;
    }
    const requestId = `${input.sessionId}:${String(id)}`;
    const request = {
      requestId,
      tool: `${String(params.serverName ?? "mcp")}.${toolName}`,
      message,
      description: typeof meta.tool_description === "string" ? meta.tool_description : undefined,
      params: meta.tool_params,
    };
    push({
      type: "approval",
      requestId: request.requestId,
      tool: request.tool,
      message: request.message,
      description: request.description,
      params: request.params,
    });
    void input.waitForApproval(request).then((decision) => {
      if (finished) return;
      send({ jsonrpc: "2.0", id, result: toCodexAction(decision) });
      push({ type: "approval_done", requestId: request.requestId, decision });
    });
  };

  let directRpcKind:
    | null
    | "compact"
    | "goal_get"
    | "goal_set"
    | "goal_clear"
    | "mcp"
    | "status"
    | "undo_list"
    | "undo_revert" = null;
  let activeCodexThreadId = "";
  let pendingGoalObjective = "";

  const nextRpcId = () => {
    turnRpcId = warmEntry ? ++warmEntry.nextRpcId : turnRpcId + 1;
    return turnRpcId;
  };

  const dispatchTurn = (threadId: string, isResumed: boolean) => {
    submitted = true;
    activeCodexThreadId = threadId;
    input.markCodexPhase?.("turn_sent");
    const rawTurnText = isResumed ? input.prompt.resumeBody ?? input.prompt.body : input.prompt.body;
    const parsed = extractTurnSlashCommand(rawTurnText);

    if (parsed) {
      if (parsed.command === "compact") {
        if (!isResumed) {
          push({ type: "delta", text: "当前会话尚未建立可压缩的原生 Codex 历史记录，继续对话几轮后再使用 `/compact`。" });
          finish();
          return;
        }
        directRpcKind = "compact";
        send({
          jsonrpc: "2.0",
          id: turnRpcId,
          method: "thread/compact/start",
          params: { threadId },
        });
        return;
      }
      if (parsed.command === "review") {
        const baseMatch = /^(?:base|branch)\s+(\S+)$/i.exec(parsed.args);
        const commitMatch = /^commit\s+([0-9a-f]{4,40})$/i.exec(parsed.args);
        const target = !parsed.args
          ? { type: "uncommittedChanges" }
          : baseMatch
            ? { type: "baseBranch", branch: baseMatch[1] }
            : commitMatch
              ? { type: "commit", sha: commitMatch[1] }
              : { type: "custom", instructions: parsed.args };
        send({
          jsonrpc: "2.0",
          id: turnRpcId,
          method: "review/start",
          params: { threadId, target },
        });
        return;
      }
      if (parsed.command === "goal") {
        if (!parsed.args) {
          directRpcKind = "goal_get";
          send({ jsonrpc: "2.0", id: turnRpcId, method: "thread/goal/get", params: { threadId } });
          return;
        }
        if (/^(?:clear|reset|off)$/i.test(parsed.args)) {
          directRpcKind = "goal_clear";
          send({ jsonrpc: "2.0", id: turnRpcId, method: "thread/goal/clear", params: { threadId, origin: "user" } });
          return;
        }
        directRpcKind = "goal_set";
        pendingGoalObjective = parsed.args;
        send({
          jsonrpc: "2.0",
          id: turnRpcId,
          method: "thread/goal/set",
          params: { threadId, objective: parsed.args, status: "active", origin: "user" },
        });
        return;
      }
      if (parsed.command === "mcp") {
        directRpcKind = "mcp";
        send({ jsonrpc: "2.0", id: turnRpcId, method: "mcpServerStatus/list", params: { threadId } });
        return;
      }
      if (parsed.command === "status") {
        directRpcKind = "status";
        send({ jsonrpc: "2.0", id: turnRpcId, method: "account/rateLimits/read", params: {} });
        return;
      }
      if (parsed.command === "undo") {
        if (!isResumed) {
          push({ type: "delta", text: "当前会话暂无可回退的 Codex 轮次。" });
          finish();
          return;
        }
        directRpcKind = "undo_list";
        send({
          jsonrpc: "2.0",
          id: turnRpcId,
          method: "thread/turns/list",
          params: { threadId, limit: 10, sortDirection: "desc" },
        });
        return;
      }
    }

    let turnText = rawTurnText;
    if (parsed) {
      const expanded =
        expandPromptSlashCommand(parsed, ["plan", "diff", "init"]) ??
        loadCodexCustomPrompt(parsed.command, parsed.args);
      if (expanded) {
        turnText = replaceTurnUserMessage(rawTurnText, expanded);
      }
    }

    send({
      jsonrpc: "2.0",
      id: turnRpcId,
      method: "turn/start",
      params: {
        threadId,
        input: [
          { type: "text", text: turnText },
          ...(input.images ?? []).map((image) => ({ type: "localImage", path: image.path })),
          ...(input.skills ?? []).map((skill) => ({
            type: "skill",
            name: skill.name,
            path: skill.path,
          })),
        ],
      },
    });
  };

  const handle = (line: string) => {
    if (finished) return;
    let message: {
      id?: number | string | null;
      method?: string;
      result?: Record<string, unknown>;
      params?: Record<string, unknown>;
      error?: unknown;
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const method = message.method;
    const params = (message.params ?? {}) as Record<string, unknown>;

    if (method) {
      if (message.id !== undefined && message.id !== null) {
        answer(message.id, method, params);
        return;
      }
      if (method === "turn/started") {
        turnStarted = true;
        if (submitted) input.markCodexPhase?.("turn_started");
        // Plan item 12: from here Codex takes an instruction into this turn (turn/steer).
        const turnId = (params.turn as { id?: string } | undefined)?.id;
        const steerThread = typeof params.threadId === "string" ? params.threadId : "";
        if (turnId && steerThread && input.onSteer) {
          input.onSteer(async (text) => {
            if (finished) throw new Error("The turn already ended.");
            send({ jsonrpc: "2.0", id: `steer-${++steers}`, method: "turn/steer", params: { threadId: steerThread, input: [{ type: "text", text }], expectedTurnId: turnId } });
          });
        }
        return;
      }
      if (method === "item/started" || method === "item/completed") {
        if (submitted) input.markCodexPhase?.("first_codex_item");
        emitStep((params.item ?? {}) as CodexItem, method === "item/completed");
        return;
      }
      if (method === "item/reasoning/summaryPartAdded") {
        startReasoning(params.itemId);
        return;
      }
      if (method === "item/reasoning/summaryTextDelta") {
        addReasoningDelta(params, "summary");
        return;
      }
      if (method === "item/reasoning/textDelta") {
        addReasoningDelta(params, "content");
        return;
      }
      if (method === "item/agentMessage/delta") {
        const delta = params.delta;
        if (typeof delta === "string" && delta) {
          if (delta.trim()) input.markCodexPhase?.("first_answer_delta");
          // A turn can hold several agent messages. Without a break between them the last word
          // of one runs into the next ("done.@sam"), which hides a leading @mention.
          const itemId = typeof params.itemId === "string" ? params.itemId : messageItemId;
          const joined = messageItemId !== undefined && itemId !== messageItemId && text.trim() && !/\s$/.test(text) ? `\n\n${delta}` : delta;
          messageItemId = itemId;
          text += joined;
          push({ type: "delta", text: joined });
        }
        return;
      }
      if (method === "thread/tokenUsage/updated") {
        // app-server: tokenUsage = { total, last } (TokenUsageBreakdown, camelCase). `total` runs for
        // the whole thread, so a resumed thread's total includes earlier turns; `last` is one request.
        // This turn's usage is total minus the thread's total before this turn's first request.
        // A resumed thread repeats its saved usage before the turn starts (12-07 live run): that
        // one is the starting point, not this turn's usage.
        const usage = (params.tokenUsage ?? params.usage) as Record<string, unknown> | undefined;
        const total = codexBreakdown((usage && "total" in usage ? usage.total : usage) as Record<string, unknown> | undefined);
        if (!total) return;
        if (!turnStarted) {
          usageBase = total;
          return;
        }
        const last = codexBreakdown((usage && "last" in usage ? usage.last : undefined) as Record<string, unknown> | undefined);
        if (last && last.inputTokens > 0) {
          lastContextTokens = last.inputTokens;
          lastCachedTokens = last.cachedTokens;
        }
        usageBase ??= last ? minusUsage(total, last) : ZERO_USAGE;
        const delta = minusUsage(total, usageBase);
        push({
          type: "usage",
          usage: {
            ...delta,
            ...(lastContextTokens > 0 ? { contextTokens: lastContextTokens, lastCachedTokens } : {}),
          },
        });
        return;
      }
      if (method === "mcpServer/startupStatus/updated") {
        if (params.name === "tacos" && params.status === "failed") {
          const reason = String(params.error ?? params.failureReason ?? "unknown error");
          push({
            type: "step",
            id: "tacos-mcp",
            kind: "info",
            title: `TaCos tools could not start: ${reason}`,
            status: "error",
          });
        }
        return;
      }
      if (method === "turn/completed") {
        const turn = params.turn as {
          status?: string;
          error?: unknown;
          items?: CodexItem[];
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            cached_input_tokens?: number;
            reasoning_output_tokens?: number;
          };
        } | undefined;
        if (turn?.usage) {
          const inputTokens = Math.max(0, Number(turn.usage.input_tokens) || 0);
          const cachedTokens = Math.max(0, Number(turn.usage.cached_input_tokens) || 0);
          push({
            type: "usage",
            usage: {
              inputTokens,
              outputTokens: Math.max(0, Number(turn.usage.output_tokens) || 0),
              cachedTokens,
              reasoningTokens: Math.max(0, Number(turn.usage.reasoning_output_tokens) || 0),
              ...(lastContextTokens > 0 ? { contextTokens: lastContextTokens, lastCachedTokens } : {}),
            },
          });
        }
        if (turn?.status === "inProgress") return;
        if (turn?.status === "failed") return finish(errorText(turn.error));
        if (turn?.status === "interrupted") {
          return finish(turn.error ? errorText(turn.error) : "The turn was interrupted.");
        }
        if (turn?.status !== "completed") {
          return finish(`Codex returned an unknown turn status: ${String(turn?.status ?? "missing")}.`);
        }
        for (const item of turn.items ?? []) {
          if (item.type !== "agentMessage" && item.type !== "agent_message") continue;
          const message = messageText(item);
          if (message) finalMessage = { id: item.id ?? "", text: message };
        }
        if (!text.trim() && finalMessage?.text) {
          input.markCodexPhase?.("answer_final_only");
          text = finalMessage.text;
          push({ type: "delta", text });
        } else if (!text.trim() && directRpcKind === "compact") {
          text = "已完成 Codex 原生会话历史压缩。";
          push({ type: "delta", text });
        }
        return finish();
      }
      if (method === "error") {
        const detail = params as { error?: unknown; willRetry?: boolean };
        lastError = errorText(detail.error);
        if (!detail.willRetry) return finish(lastError);
        return;
      }
      return;
    }

    if (message.id === 1) {
      if (message.error) return finish(errorText(message.error));
      input.markCodexPhase?.("initialized");
      send({ jsonrpc: "2.0", method: "initialized" });
      const common = {
        cwd: input.cwd,
        sandbox,
        // Full keeps machine sandbox open. MCP still uses on-request so delete tools can ask (H-P3-19).
        approvalPolicy: "on-request",
      };
      // #79: resume this thread's earlier Codex session instead of replaying the prompt.
      if (input.nativeSessionId) {
        resuming = true;
        send({
          jsonrpc: "2.0",
          id: 2,
          method: "thread/resume",
          params: { ...common, threadId: input.nativeSessionId },
        });
      } else {
        send({
          jsonrpc: "2.0",
          id: 2,
          method: "thread/start",
          params: { ...common, ephemeral: false },
        });
      }
      return;
    }
    if (message.id === threadRequestId) {
      if (submitted) return;
      const threadId = (message.result?.thread as { id?: string } | undefined)?.id;
      if (resuming && (message.error || threadId !== input.nativeSessionId)) {
        // The stored session is gone (CLI upgraded or thread archived): start fresh.
        resuming = false;
        threadRequestId = 4;
        send({
          jsonrpc: "2.0",
          id: threadRequestId,
          method: "thread/start",
          params: {
            cwd: input.cwd,
            sandbox,
            approvalPolicy: "on-request",
            ephemeral: false,
          },
        });
        return;
      }
      if (message.error) return finish(errorText(message.error));
      if (!threadId) return finish("Codex did not open a conversation.");
      if (warmEntry) warmEntry.nativeThreadId = threadId;
      input.markCodexPhase?.("thread_open");
      if (!resuming) push({ type: "session", id: threadId });
      dispatchTurn(threadId, resuming);
      return;
    }
    if (message.id === turnRpcId) {
      if (message.error) return finish(errorText(message.error));
      const res = (message.result ?? {}) as Record<string, unknown>;
      if (directRpcKind === "goal_get") {
        const goal = (res.goal ?? res) as { objective?: unknown; status?: unknown; tokenBudget?: unknown } | null;
        const objective = typeof goal?.objective === "string" ? goal.objective.trim() : "";
        const status = typeof goal?.status === "string" ? goal.status : "";
        const reply = objective
          ? `**当前会话目标**${status ? `（${status}）` : ""}\n\n> ${objective}`
          : "当前会话尚未设置目标。使用 `/goal <目标描述>` 可为本会话设定目标。";
        text = reply;
        push({ type: "delta", text: reply });
        return finish();
      }
      if (directRpcKind === "goal_set") {
        const reply = `已设置当前 Codex 会话目标：\n\n> ${pendingGoalObjective}`;
        text = reply;
        push({ type: "delta", text: reply });
        return finish();
      }
      if (directRpcKind === "goal_clear") {
        const reply = "已清除当前 Codex 会话目标。";
        text = reply;
        push({ type: "delta", text: reply });
        return finish();
      }
      if (directRpcKind === "mcp") {
        const list = Array.isArray(res.data)
          ? (res.data as Record<string, unknown>[])
          : Array.isArray(res.servers)
            ? (res.servers as Record<string, unknown>[])
            : [];
        const lines = ["**已连接的 MCP 服务**", ""];
        if (list.length === 0) {
          lines.push("- 当前未检测到活跃的 MCP 服务。");
        } else {
          for (const item of list) {
            const name = String(item.name ?? "mcp");
            const auth = typeof item.authStatus === "string" ? item.authStatus : "";
            const tools = item.tools && typeof item.tools === "object" ? Object.keys(item.tools as Record<string, unknown>).length : null;
            const meta = [auth, tools !== null ? `${tools} 个工具` : ""].filter(Boolean).join(" · ");
            lines.push(`- \`${name}\`${meta ? ` — ${meta}` : ""}`);
          }
        }
        const reply = lines.join("\n");
        text = reply;
        push({ type: "delta", text: reply });
        return finish();
      }
      if (directRpcKind === "status") {
        const lines = [
          "**Codex 会话状态**",
          "",
          `- **模型**：\`${input.model || "默认"}\`${effectiveEffort ? ` · 推理档位 \`${effectiveEffort}\`` : ""}`,
          `- **会话 ID**：\`${activeCodexThreadId || "未分配"}\``,
        ];
        const limits = (res.rateLimits ?? res) as Record<string, unknown>;
        const primary = limits.primary as { usedPercent?: number; resetsAt?: number | string } | undefined;
        const secondary = limits.secondary as { usedPercent?: number; resetsAt?: number | string } | undefined;
        const formatWindow = (label: string, win?: { usedPercent?: number; resetsAt?: number | string }) => {
          if (!win || typeof win.usedPercent !== "number") return;
          const left = Math.max(0, Math.min(100, Math.round(100 - win.usedPercent)));
          const resetMs = typeof win.resetsAt === "number" ? (win.resetsAt > 1e12 ? win.resetsAt : win.resetsAt * 1000) : typeof win.resetsAt === "string" ? Date.parse(win.resetsAt) : NaN;
          const resetText = Number.isFinite(resetMs) ? `（重置于 ${new Date(resetMs).toLocaleString("zh-CN")}）` : "";
          lines.push(`- **${label}**：剩余 ${left}%${resetText}`);
        };
        formatWindow("短期额度", primary);
        formatWindow("周期额度", secondary);
        const reply = lines.join("\n");
        text = reply;
        push({ type: "delta", text: reply });
        return finish();
      }
      if (directRpcKind === "undo_list") {
        const turns = (Array.isArray(res.turns) ? res.turns : Array.isArray(res.data) ? res.data : []) as { id?: string }[];
        const latestTurnId = turns.find((item) => typeof item?.id === "string" && item.id)?.id;
        if (!latestTurnId) {
          const reply = "当前会话没有找到可回退的历史轮次。";
          text = reply;
          push({ type: "delta", text: reply });
          return finish();
        }
        directRpcKind = "undo_revert";
        send({
          jsonrpc: "2.0",
          id: nextRpcId(),
          method: "thread/revert",
          params: { threadId: activeCodexThreadId, beforeTurnId: latestTurnId },
        });
        return;
      }
      if (directRpcKind === "undo_revert") {
        const reply = "已回退上一轮 Codex 会话历史（不会撤回本地文件改动）。";
        text = reply;
        push({ type: "delta", text: reply });
        return finish();
      }
      return;
    }
  };

  const callbacks = {
    onLine: (line: string) => handle(line),
    onStderr: (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
      if (log) {
        proc.stderr?.pause();
        void log?.write(chunk).finally(() => proc.stderr?.resume());
      }
    },
    onError: (err: Error) => finish(`Could not start Codex: ${err.message}`),
    onExit: (code: number | null) => {
      if (!finished) finish(stderrTail(stderr, `Codex exited with code ${code ?? "unknown"}.`));
    },
  };

  warmEntry = input.sharedSandbox ? null : acquireWarmCodex(input.sessionId, fingerprint, input.nativeSessionId, callbacks);
  if (warmEntry) {
    reusedWarm = true;
    proc = warmEntry.proc;
    gateway = warmEntry.gateway;
    child = proc;
    turnRpcId = ++warmEntry.nextRpcId;
    input.markCodexPhase?.("spawn");
    input.markCodexPhase?.("initialized");
    input.markCodexPhase?.("thread_open");
  } else {
    const args = ["app-server", "-c", "notify=[]", "-c", "plugins={}"];
    if (own) {
      try {
        gateway = await startCodexGateway(own, input.proxy);
      } catch (err) {
        unsubscribe();
        clearGrantFile();
        if (timer) clearTimeout(timer);
        yield { type: "error", message: err instanceof Error ? err.message : "Could not start Codex." };
        yield { type: "done" };
        return;
      }
      args.push(...ownEndpointArgs(own, gateway));
    }
    if (!own && input.model) args.push("-c", `model=${tomlString(input.model)}`);
    if (effectiveEffort) args.push("-c", `model_reasoning_effort=${tomlString(effectiveEffort)}`);
    const childEnv = cliEnv(input.proxy);
    if (input.isolateAmbientMcp) {
      try {
        args.push(...await isolateCodexMcpArgs(binary, input.cwd, childEnv));
      } catch (err) {
        unsubscribe();
        clearGrantFile();
        if (timer) clearTimeout(timer);
        gateway?.close();
        yield { type: "error", message: err instanceof Error ? err.message : "Could not isolate ambient Codex MCP servers." };
        yield { type: "done" };
        return;
      }
    }
    if (finished || input.signal?.aborted) {
      finish("The turn was cancelled.");
      clearGrantFile();
      gateway?.close();
      yield { type: "error", message: failed ?? "The turn was cancelled." };
      return;
    }
    if (input.mcp) {
      const mcpWithGrant = grantFile
        ? { ...input.mcp, env: { ...(input.mcp.env ?? {}), TACOS_AGENT_GRANT_FILE: grantFile } }
        : input.mcp;
      args.push(...mcpConfigArgs(mcpWithGrant));
    } else {
      args.push("-c", "mcp_servers={}");
    }

    try {
      const isolatedCodexHome = input.sharedSandbox ? prepareIsolatedCodexHome(input.cwd) : null;
      const launch = wrapSandboxedSpawn(binary, args, input.sharedSandbox, {
        cwd: input.cwd,
        extraReadFiles: input.mcp?.args[0] ? [input.mcp.args[0]] : [],
      });
      proc = spawn(launch.command, launch.args, {
        cwd: input.cwd,
        env: {
          ...childEnv,
          ...(isolatedCodexHome ? { CODEX_HOME: isolatedCodexHome } : {}),
          // The gateway is on this machine: a proxy must not stand between Codex and it.
          ...(own && gateway
            ? { [own.endpoint.envVar]: gateway.key, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" }
            : {}),
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      unsubscribe();
      clearGrantFile();
      if (timer) clearTimeout(timer);
      gateway?.close();
      yield { type: "error", message: err instanceof Error ? err.message : "Could not start Codex." };
      yield { type: "done" };
      return;
    }
    child = proc;
    proc.once("spawn", () => input.markCodexPhase?.("spawn"));
    if (!proc.stdout || !proc.stderr) {
      unsubscribe();
      clearGrantFile();
      if (timer) clearTimeout(timer);
      gateway?.close();
      killProcessTree(proc);
      yield { type: "error", message: "Codex did not provide a stream." };
      yield { type: "done" };
      return;
    }
    warmEntry = registerWarmCodex({
      sessionId: input.sessionId,
      fingerprint,
      proc,
      gateway,
      callbacks,
      ephemeral: Boolean(input.sharedSandbox),
    });
  }

  const onAbort = () => finish("The turn was cancelled.");
  input.signal?.addEventListener("abort", onAbort, { once: true });
  if (input.signal?.aborted) {
    onAbort();
  } else if (reusedWarm && warmEntry) {
    resuming = true;
    dispatchTurn(warmEntry.nativeThreadId, true);
  } else {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "tacos", title: "TaCos", version: "0.1.0" } },
    });
  }

  try {
    while (!finished || queue.length > 0) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
        notify = null;
        continue;
      }
      const event=queue.shift()!;queuedBytes-=Buffer.byteLength(JSON.stringify(event));if(queuedBytes<256*1024)child?.stdout?.resume();yield event;
    }
    if (failed) yield { type: "error", message: failed };
    else yield { type: "done" };
  } finally {
    unsubscribe();
    input.signal?.removeEventListener("abort", onAbort);
    if (timer) clearTimeout(timer);
    clearGrantFile();
    if (shouldPark && warmEntry) {
      parkWarmCodex(warmEntry);
    } else if (warmEntry) {
      disposeWarmCodexEntry(warmEntry);
    } else {
      gateway?.close();
      killProcessTree(proc);
    }
  }
}
