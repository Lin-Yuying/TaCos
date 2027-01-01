import {
  AGENT_TOOLS,
  discoverAgentTools,
  executeAgentTool,
  listProgressiveAgentTools,
  namesWriteTarget,
  NO_WRITE_TARGET,
  reachesOtherPeople,
  writesElsewhere,
} from "@/lib/agent-tools";
import { decideToolApproval, deniedText } from "@/lib/agent-tool-policy";
import { inferContextWindow } from "@/lib/agent-context.shared";
import { isOwnAgentThread } from "@/lib/org/memories";
import { toolRulesForThread } from "@/lib/org/tool-rules";
import { newApprovalRequestId, publishToolApproval, waitForAgentApproval, type ToolGrant } from "@/lib/agent-sessions";
import type { TurnEvent, TurnUsage } from "@/lib/harness/types";
import type { AgentApiEndpoint } from "@/lib/agent-api-config";
import {
  addUsage,
  AgentApiError,
  fetchChat,
  modelFor,
  readSse,
  sleep,
  usageOf,
  type ApiChatMessage,
  type ApiStreamChunk,
  type ApiTool,
} from "@/lib/agent-api-client";

// #79: the built-in API agent. It owns the loop (the harness adapters do not), so TaCos
// keeps the same per-turn grant, approval cards and tool route semantics as a CLI turn.
// No budget: iteration count is a process guard, never shown as a limit in the UI.

const DEFAULT_MAX_ITERATIONS = 20;
const REQUEST_TIMEOUT_MS = 120_000;
const RETRY_BASE_MS = 300;

function maxIterations(): number {
  const raw = Number(process.env.TACOS_API_AGENT_MAX_ITERATIONS);
  return Number.isFinite(raw) && raw >= 1 ? Math.min(100, Math.floor(raw)) : DEFAULT_MAX_ITERATIONS;
}

function toApiTool(tool: { name: string; description: string; inputSchema: Record<string, unknown> }): ApiTool {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  };
}

function apiToolsForGrant(grant: ToolGrant, allowMemory: boolean): ApiTool[] {
  return listProgressiveAgentTools({
    hasProject: Boolean(grant.projectId),
    readOnly: Boolean(grant.readOnly),
    allowMemory,
  }).map((tool) => toApiTool(tool as unknown as { name: string; description: string; inputSchema: Record<string, unknown> }));
}

function promoteDiscoveredApiTools(
  rawJson: string,
  turnTools: ApiTool[],
  activeToolNames: Set<string>,
  opts: { readOnly: boolean; allowMemory: boolean }
): void {
  let parsed: { tools?: Array<{ name?: unknown }> };
  try {
    parsed = JSON.parse(rawJson) as { tools?: Array<{ name?: unknown }> };
  } catch {
    return;
  }
  if (!Array.isArray(parsed.tools) || parsed.tools.length === 0) return;
  const byName = new Map(AGENT_TOOLS.map((t) => [t.name, t]));
  // Cap promoted tools per turn so category="all" never bloats the function list.
  const MAX_PROMOTED_TOTAL = 28;
  for (const entry of parsed.tools) {
    if (turnTools.length >= MAX_PROMOTED_TOTAL) break;
    const name = typeof entry?.name === "string" ? entry.name : "";
    if (!name || activeToolNames.has(name)) continue;
    const spec = byName.get(name);
    if (!spec) continue;
    if (spec.suggest && !opts.readOnly) continue;
    if (opts.readOnly && spec.write && !spec.memory) continue;
    if (spec.memory && !opts.allowMemory) continue;
    activeToolNames.add(spec.name);
    turnTools.push(toApiTool(spec as unknown as { name: string; description: string; inputSchema: Record<string, unknown> }));
  }
}

export type ApiTurnInput = {
  workspaceId: string;
  userId: string;
  threadId: string;
  issueId?: string | null;
  agentId?: string | null;
  endpoints: AgentApiEndpoint[];
  model: string;
  messages: ApiChatMessage[];
  grant: ToolGrant;
  signal?: AbortSignal;
  proxy?: string;
  approvalWaitMs?: number;
  /** Info steps to emit before the first request (for example a compaction notice). */
  prelude?: TurnEvent[];
};

type ToolCall = { id: string; name: string; arguments: string };

function toolResult(text: string): string {
  return text.slice(0, 20_000);
}

/**
 * Mid-turn context guard: if a multi-step API turn accumulates huge tool outputs that
 * approach the model's window, fold stale tool results (older than the latest 4) into
 * compact previews so the turn finishes cleanly instead of hitting HTTP 400 context overflow.
 */
export function foldStaleToolResults(messages: ApiChatMessage[], model: string): number {
  const windowTokens = inferContextWindow("api", model);
  const budgetChars = Math.max(48_000, Math.min(240_000, Math.round(windowTokens * 0.55 * 2.2)));
  let totalChars = messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
  if (totalChars <= budgetChars) return 0;
  const toolIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === "tool") toolIndices.push(i);
  }
  const foldable = toolIndices.slice(0, Math.max(0, toolIndices.length - 4));
  let foldedCount = 0;
  for (const idx of foldable) {
    if (totalChars <= budgetChars) break;
    const msg = messages[idx]!;
    const raw = msg.content ?? "";
    if (raw.length <= 600 || raw.startsWith("[Earlier tool output folded")) continue;
    const preview = raw.slice(0, 280).replace(/\s+/g, " ").trim();
    const compact = `[Earlier tool output folded to preserve context (${raw.length} chars). Preview: ${preview}…]`;
    totalChars -= raw.length - compact.length;
    messages[idx] = { ...msg, content: compact };
    foldedCount += 1;
  }
  return foldedCount;
}

function parseArgs(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: raw.trim() ? JSON.parse(raw) : {} };
  } catch {
    return { ok: false, error: "The model sent invalid JSON arguments for this tool." };
  }
}

async function* requestStream(input: {
  endpoints: AgentApiEndpoint[];
  model: string;
  messages: ApiChatMessage[];
  tools: ApiTool[];
  signal?: AbortSignal;
  proxy?: string;
}): AsyncGenerator<
  { kind: "chunk"; chunk: ApiStreamChunk; endpoint: AgentApiEndpoint } | { kind: "error"; error: string }
> {
  let lastError: string = "Could not reach the model API";
  for (const endpoint of input.endpoints) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let sent = false;
      try {
        const response = await fetchChat({
          endpoint,
          model: modelFor(endpoint, input.model),
          messages: input.messages,
          stream: true,
          tools: input.tools,
          proxy: input.proxy,
          signal: input.signal
            ? AbortSignal.any([input.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
            : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        for await (const chunk of readSse(response)) {
          sent = true;
          yield { kind: "chunk", chunk, endpoint };
        }
        return;
      } catch (err) {
        if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
          if (input.signal?.aborted) throw err;
          lastError = "The model API did not answer in time. Retry the turn.";
          break;
        }
        // Some text already reached the browser; a retry would duplicate it.
        if (sent) {
          lastError = err instanceof Error ? err.message : "The model API stream broke.";
          yield { kind: "error", error: lastError };
          return;
        }
        if (err instanceof AgentApiError) {
          lastError = err.message;
          if (!err.retryable) break;
          if (attempt < 2) await sleep(RETRY_BASE_MS * 2 ** attempt, input.signal);
          continue;
        }
        lastError = err instanceof Error ? err.message : "The model API request failed";
        break;
      }
    }
  }
  yield { kind: "error", error: lastError };
}

function usageEvent(usage: TurnUsage): Extract<TurnEvent, { type: "usage" }> {
  return { type: "usage", usage };
}

export async function* runApiAgentTurn(input: ApiTurnInput): AsyncGenerator<TurnEvent> {
  if (input.endpoints.length === 0) {
    yield {
      type: "error",
      message: "The built-in API agent has no model API configured.",
    };
    return;
  }
  for (const event of input.prelude ?? []) yield event;

  const messages: ApiChatMessage[] = [...input.messages];
  const allowMemory =
    !input.grant.readOnly &&
    Boolean(input.grant.threadId) &&
    (await isOwnAgentThread(input.grant.userId, input.grant.threadId));
  const turnTools = apiToolsForGrant(input.grant, allowMemory);
  const activeToolNames = new Set(turnTools.map((tool) => tool.function.name));
  let totalUsage: TurnUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0 };
  let reported = false;
  const guard = maxIterations();

  for (let iteration = 0; iteration < guard; iteration++) {
    foldStaleToolResults(messages, input.model);
    let text = "";
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    let turnUsage: TurnUsage | null = null;

    for await (const frame of requestStream({
      endpoints: input.endpoints,
      model: input.model,
      messages,
      tools: turnTools,
      signal: input.signal,
      proxy: input.proxy,
    })) {
      if (frame.kind === "error") {
        if (reported) yield usageEvent(totalUsage);
        yield { type: "error", message: frame.error };
        return;
      }
      const chunk = frame.chunk;
      if (chunk.error) {
        const errMsg = typeof chunk.error === "string" ? chunk.error : chunk.error.message || "The model API returned an error.";
        if (reported) yield usageEvent(totalUsage);
        yield { type: "error", message: errMsg };
        return;
      }
      if (chunk.usage) turnUsage = usageOf(chunk);
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content) {
        text += delta.content;
        yield { type: "delta", text: delta.content };
      }
      for (const call of delta.tool_calls ?? []) {
        const known = calls.get(call.index) ?? { id: "", name: "", arguments: "" };
        calls.set(call.index, {
          id: call.id || known.id || `call-${iteration}-${call.index}`,
          name: call.function?.name || known.name,
          arguments: known.arguments + (call.function?.arguments ?? ""),
        });
      }
    }

    if (turnUsage) {
      totalUsage = {
        ...addUsage(totalUsage, turnUsage),
        ...(turnUsage.inputTokens > 0
          ? { contextTokens: turnUsage.inputTokens, lastCachedTokens: turnUsage.cachedTokens }
          : totalUsage.contextTokens
            ? { contextTokens: totalUsage.contextTokens, lastCachedTokens: totalUsage.lastCachedTokens }
            : {}),
      };
      reported = true;
      yield usageEvent(totalUsage);
    }

    const toolCalls: ToolCall[] = [...calls.values()].filter((call) => call.name);
    if (toolCalls.length === 0) {
      if (!text.trim()) {
        yield { type: "error", message: "The model API returned an empty response." };
        return;
      }
      yield { type: "done" };
      return;
    }

    messages.push({
      role: "assistant",
      content: text || null,
      tool_calls: toolCalls.map((call) => ({
        id: call.id,
        type: "function" as const,
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    for (const call of toolCalls) {
      const parsed = parseArgs(call.arguments);
      if (!parsed.ok) {
        messages.push({ role: "tool", tool_call_id: call.id, content: parsed.error });
        yield {
          type: "step",
          id: call.id,
          kind: "tool",
          title: `tacos.${call.name}`,
          status: "error",
          detail: parsed.error,
        };
        continue;
      }

      let targetName = call.name;
      let targetArgs: unknown = parsed.value;
      if (targetName === "discover_tools") {
        const content = toolResult(discoverAgentTools(targetArgs, { readOnly: Boolean(input.grant.readOnly) }));
        promoteDiscoveredApiTools(content, turnTools, activeToolNames, {
          readOnly: Boolean(input.grant.readOnly),
          allowMemory,
        });
        messages.push({ role: "tool", tool_call_id: call.id, content });
        yield {
          type: "step",
          id: call.id,
          kind: "tool",
          title: "tacos.discover_tools",
          status: "done",
          detail: content.slice(0, 4_000),
        };
        continue;
      }
      if (targetName === "call_tool") {
        const inner =
          targetArgs && typeof targetArgs === "object" && !Array.isArray(targetArgs)
            ? (targetArgs as { name?: unknown; arguments?: unknown })
            : {};
        targetName = typeof inner.name === "string" ? inner.name.trim() : "";
        targetArgs = inner.arguments !== undefined ? inner.arguments : {};
        if (!targetName || targetName === "call_tool") {
          const msg = 'call_tool requires a concrete target tool "name".';
          messages.push({ role: "tool", tool_call_id: call.id, content: msg });
          yield { type: "step", id: call.id, kind: "tool", title: "tacos.call_tool", status: "error", detail: msg };
          continue;
        }
        if (targetName === "discover_tools") {
          const content = toolResult(discoverAgentTools(targetArgs, { readOnly: Boolean(input.grant.readOnly) }));
          promoteDiscoveredApiTools(content, turnTools, activeToolNames, {
            readOnly: Boolean(input.grant.readOnly),
            allowMemory,
          });
          messages.push({ role: "tool", tool_call_id: call.id, content });
          yield {
            type: "step",
            id: call.id,
            kind: "tool",
            title: "tacos.discover_tools",
            status: "done",
            detail: content.slice(0, 4_000),
          };
          continue;
        }
      }

      const spec = AGENT_TOOLS.find((tool) => tool.name === targetName);
      if (!spec) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: `Unknown tool "${targetName}".`,
        });
        yield {
          type: "step",
          id: call.id,
          kind: "tool",
          title: `tacos.${targetName}`,
          status: "error",
          detail: "Unknown tool.",
        };
        continue;
      }
      if (spec.write && !spec.memory && !namesWriteTarget(targetArgs)) {
        messages.push({ role: "tool", tool_call_id: call.id, content: NO_WRITE_TARGET });
        yield {
          type: "step",
          id: call.id,
          kind: "tool",
          title: `tacos.${targetName}`,
          status: "denied",
          detail: NO_WRITE_TARGET,
        };
        continue;
      }

      yield {
        type: "step",
        id: call.id,
        kind: "tool",
        title: `tacos.${targetName}`,
        status: "running",
        detail: JSON.stringify(targetArgs, null, 2).slice(0, 4_000),
      };

      const ctx = {
        workspaceId: input.grant.workspaceId,
        projectId: input.grant.projectId,
        projectKey: input.grant.projectKey,
        userId: input.grant.userId,
        threadId: input.grant.threadId,
        readOnly: input.grant.readOnly,
        allowCrossWorkspace: input.grant.allowCrossWorkspace,
        allowedProjectIds: input.grant.allowedProjectIds,
        allowPrivateDocs: input.grant.allowPrivateDocs,
        agentId: input.grant.agentId,
      };
      // Plan items 10–11: a proactive run only reads; a personal agent's Deny rule refuses.
      const threadRules = toolRulesForThread(input.grant.threadId, input.grant.userId);
      let verdict = decideToolApproval(spec, input.grant, threadRules);
      // Match /api/agent/tools: assigning tasks to teammates falls under the outreach rule.
      if (verdict !== "deny" && (await reachesOtherPeople(ctx, targetName, targetArgs))) {
        const outreachRule = threadRules.add_comment;
        if (outreachRule === "deny") verdict = "deny";
        else if (outreachRule === "ask" || (!outreachRule && input.grant.approval === "ask")) verdict = "confirm";
      }
      if (verdict === "deny") {
        const text = deniedText(targetName, input.grant);
        messages.push({ role: "tool", tool_call_id: call.id, content: text });
        yield { type: "step", id: call.id, kind: "tool", title: `tacos.${targetName}`, status: "denied", detail: text };
        continue;
      }
      let needsCard = verdict === "confirm";
      if (!needsCard && spec.write) {
        needsCard = await writesElsewhere(ctx, targetName, targetArgs).catch(() => true);
      }
      if (needsCard) {
        const requestId = newApprovalRequestId();
        publishToolApproval(input.threadId, {
          requestId,
          tool: `tacos.${targetName}`,
          message: `Allow tool "${targetName}"?`,
          description: spec.description,
          params: targetArgs,
        }, { ttlMs: input.approvalWaitMs });
        // Register the waiter before the card reaches the browser, or a fast answer is lost.
        const waiting = waitForAgentApproval(requestId, {
          signal: input.signal,
          timeoutMs: input.approvalWaitMs,
          owner: { workspaceId: input.grant.workspaceId, threadId: input.grant.threadId, userId: input.grant.userId },
        });
        yield {
          type: "approval",
          requestId,
          tool: `tacos.${targetName}`,
          message: `Allow tool "${targetName}"?`,
          description: spec.description,
          params: targetArgs,
        };
        const decision = await waiting;
        yield { type: "approval_done", requestId, decision: decision === "accept" ? "allow" : "deny" };
        if (decision !== "accept") {
          messages.push({ role: "tool", tool_call_id: call.id, content: `The person denied tool "${targetName}".` });
          yield {
            type: "step",
            id: call.id,
            kind: "tool",
            title: `tacos.${targetName}`,
            status: "denied",
            detail: "Denied by the person.",
          };
          continue;
        }
      }

      try {
        const result = await executeAgentTool(ctx, targetName, targetArgs);
        const content = toolResult(result.text);
        messages.push({ role: "tool", tool_call_id: call.id, content });
        const detail =
          targetName === "remember"
            ? JSON.stringify({ arguments: targetArgs, result: content.slice(0, 2_000) }).slice(0, 4_000)
            : content.slice(0, 4_000);
        yield {
          type: "step",
          id: call.id,
          kind: "tool",
          title: `tacos.${targetName}`,
          status: result.isError ? "error" : "done",
          detail,
        };
      } catch (err) {
        const content = err instanceof Error ? err.message : "The tool failed.";
        messages.push({ role: "tool", tool_call_id: call.id, content });
        yield {
          type: "step",
          id: call.id,
          kind: "tool",
          title: `tacos.${targetName}`,
          status: "error",
          detail: content,
        };
      }
    }
  }

  yield {
    type: "error",
    message: "The API agent reached its internal step guard. Retry the turn, or narrow the request.",
  };
}
