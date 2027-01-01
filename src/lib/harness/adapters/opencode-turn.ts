/**
 * OpenCode turn (H-P4-22).
 * Mounts the TaCos MCP shim via OPENCODE_CONFIG_CONTENT.
 * Headless `run` auto-rejects "ask" permissions, so write cards are mediated in /api/agent/tools.
 * Built-in edit/bash stay denied. MCP tools are allowed; TaCos gates writes.
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { subscribeToolApprovals, waitForAgentApproval } from "@/lib/agent-sessions";
import { findHarnessBinary } from "../detect-bin";
import { ownEndpoint } from "../own-endpoint";
import { opencodePermissionMap } from "../permission-map";
import { wrapSandboxedSpawn } from "../sandbox";
import { killProcessTree, sanitizedHarnessEnv } from "../safe-fs";
import { thinkingStep } from "../thinking";
import type { TurnEvent, TurnInput } from "../types";
import type { TurnLog } from "../turn-log";
import { writeBriefFile } from "../brief-file";
import { expandPromptSlashCommand, extractTurnSlashCommand, replaceTurnUserMessage } from "../commands";
import { usageTotal } from "../usage";

const TURN_TIMEOUT_MS = 300_000;
const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

function buildConfig(input: TurnInput): Record<string, unknown> {
  const mcp: Record<string, unknown> = {};
  if (input.mcp) {
    mcp.tacos = {
      type: "local",
      command: [input.mcp.command, ...input.mcp.args],
      enabled: true,
      environment: input.mcp.env ?? {},
    };
  }
  const own = ownEndpoint(input);
  return {
    $schema: "https://opencode.ai/config.json",
    mcp,
    // OPENCODE_DISABLE_PROJECT_CONFIG also stops OpenCode reading AGENTS.md from the folder,
    // so the brief file (decision 8) is named here. Checked with OpenCode 1.19.5, 2026-12-03.
    instructions: [path.join(input.cwd, "AGENTS.md")],
    ...(own
      ? {
          provider: {
            [own.endpoint.id]: {
              npm: "@ai-sdk/openai-compatible",
              name: own.endpoint.label,
              // Names the variable, never the key: OpenCode reads the value from this turn's environment.
              options: { baseURL: own.endpoint.baseUrl, apiKey: `{env:${own.endpoint.envVar}}` },
              models: Object.fromEntries(own.endpoint.models.map((id) => [id, { name: id }])),
            },
          },
        }
      : {}),
    // Strategy B: map TaCos approval mode (Ask / Auto / Full) & readOnly to OpenCode permissions.
    permission: opencodePermissionMap(input.approval, input.readOnly, Boolean(input.sharedSandbox)),
  };
}

function buildEnv(input: TurnInput): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...sanitizedHarnessEnv(process.env),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(buildConfig(input)),
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_PERMISSION: JSON.stringify(opencodePermissionMap(input.approval, input.readOnly, Boolean(input.sharedSandbox))),
  };
  if (input.proxy) {
    for (const key of PROXY_KEYS) env[key] = input.proxy;
  }
  const own = ownEndpoint(input);
  if (own) env[own.endpoint.envVar] = own.key;
  return env;
}

// Decision 8: the brief reaches the harness through its instruction file, not the message.
// A resumed OpenCode session already holds what it saw; it gets only what it missed.
function messageText(input: TurnInput): string {
  const raw = (input.nativeSessionId && input.prompt.resumeBody !== undefined ? input.prompt.resumeBody : input.prompt.body)?.trim() || "Hello";
  const parsed = extractTurnSlashCommand(raw);
  const expanded = parsed ? expandPromptSlashCommand(parsed, ["plan", "review", "diff"]) : null;
  return expanded ? replaceTurnUserMessage(raw, expanded) : raw;
}

/** OpenCode keeps its own keys, so the fix is on its side, not in TaCos. The raw text stays in the turn log. */
export function explainOpencodeError(message: string): string {
  if (/authentication fails|invalid.*api key|api key.*invalid|unauthorized/i.test(message)) {
    return "OpenCode's stored API key was rejected. Run `opencode auth login` to replace it, or pick another model.";
  }
  return message;
}

export async function* openOpencodeTurn(input: TurnInput, log?: TurnLog): AsyncGenerator<TurnEvent> {
  const binary = findHarnessBinary("opencode");
  if (!binary) {
    yield { type: "error", message: "OpenCode is not installed on this machine." };
    yield { type: "done" };
    return;
  }

  // Decision 8: OpenCode reads the brief from AGENTS.md in the --dir folder.
  writeBriefFile(input.cwd, "opencode", input.prompt.system);
  const buildArgs = (resumeSession: string | null) => {
    const next = ["run", "--format", "json", "--thinking", "--auto", "--dir", input.cwd];
    if (resumeSession) next.push("--session", resumeSession);
    const raw = resumeSession ? messageText(input) : (input.prompt.body?.trim() || "Hello");
    const parsed = !resumeSession ? extractTurnSlashCommand(raw) : null;
    const expanded = parsed ? expandPromptSlashCommand(parsed, ["plan", "review", "diff"]) : null;
    next.push(expanded ? replaceTurnUserMessage(raw, expanded) : raw);
    for (const image of input.images ?? []) next.splice(1, 0, "--file", image.path);
    if (input.model) next.splice(1, 0, "--model", input.model);
    if (input.effort) next.splice(1, 0, "--variant", input.effort);
    return next;
  };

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
  let sawText = false;
  let thinkingCount = 0;
  const usage = usageTotal();
  // One count per model call. The same step-finish part can arrive more than once.
  const countedSteps = new Set<string>();
  type StepTokens = { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
  const addStep = (id: string, tokens: StepTokens | undefined) => {
    if (!tokens || countedSteps.has(id)) return;
    countedSteps.add(id);
    push({ type: "usage", usage: usage.add({ input: tokens.input, output: tokens.output, reasoning: tokens.reasoning, cacheRead: tokens.cache?.read, cacheWrite: tokens.cache?.write }) });
  };
  // #79: OpenCode names its session in the event payload; save it for the next turn.
  let announcedSession = input.nativeSessionId ?? "";

  const finish = (error?: string) => {
    if (finished) return;
    finished = true;
    unsubscribe();
    if (error) push({ type: "error", message: error });
    push({ type: "done" });
    killProcessTree(child);
    wake?.();
  };

  const start = (resumeSession: string | null) => {
    stderr = "";
    announcedSession = resumeSession ?? "";
    let proc: ChildProcess;
    try {
      const launch = wrapSandboxedSpawn(binary, buildArgs(resumeSession), input.sharedSandbox, {
        cwd: input.cwd,
        extraReadFiles: input.mcp?.args[0] ? [input.mcp.args[0]] : [],
      });
      proc = spawn(launch.command, launch.args, {
        cwd: input.cwd,
        env: buildEnv(input),
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = proc;
    } catch (err) {
      finish(err instanceof Error ? err.message : "Could not start OpenCode.");
      return;
    }

    if (proc.stdout) {
      let buffer = "";
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk: string) => {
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
    } else {
      finish("OpenCode did not provide a stream.");
      return;
    }

    if (proc.stderr) {
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-4_000);
        if (log) { proc.stderr?.pause(); void log?.write(chunk).finally(() => proc.stderr?.resume()); }
      });
    }

    proc.on("error", (err) => finish(`Could not start OpenCode: ${err.message}`));
    // "close", not "exit": the last lines of stdout can still be on their way when it exits.
    proc.on("close", (code) => {
      if (finished) return;
      // If resuming a stale OpenCode session failed before any output, retry once with a fresh session.
      if (code !== 0 && resumeSession && !sawText) {
        start(null);
        return;
      }
      const detail = stderr.trim()
        ? stderr.trim().split("\n").slice(-3).join(" ")
        : `OpenCode exited with code ${code ?? "unknown"}.`;
      // `opencode run` has no closing event of its own; a clean exit is how a turn ends.
      finish(code === 0 ? undefined : detail);
    });
  };

  const timer = setTimeout(() => finish("OpenCode took longer than its time limit."), input.timeoutMs ?? TURN_TIMEOUT_MS);
  start(input.nativeSessionId ?? null);

  function handleLine(line: string) {
    let message: {
      type?: string;
      properties?: Record<string, unknown>;
      part?: {
        text?: unknown;
        tool?: unknown;
        callID?: unknown;
        state?: { status?: unknown };
      };
      error?: string | { name?: string; message?: string; data?: { message?: string } };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const type = message.type ?? "";
    const props = message.properties ?? {};
    const sessionCandidate =
      (typeof props.sessionID === "string" && props.sessionID) ||
      (typeof (props.info as { sessionID?: unknown } | undefined)?.sessionID === "string"
        ? ((props.info as { sessionID: string }).sessionID)
        : "") ||
      (typeof (props.part as { sessionID?: unknown } | undefined)?.sessionID === "string"
        ? ((props.part as { sessionID: string }).sessionID)
        : "");
    if (sessionCandidate && sessionCandidate !== announcedSession) {
      announcedSession = sessionCandidate;
      push({ type: "session", id: sessionCandidate });
    }

    // `opencode run --format json` writes whole parts: each text, tool or error line stands alone.
    // OpenCode's tokens.input excludes cache reads and writes.
    if (type === "step_finish") {
      const part = message.part as { id?: string; tokens?: StepTokens } | undefined;
      addStep(String(part?.id ?? `step-${countedSteps.size}`), part?.tokens);
      return;
    }
    if (type === "session.next.step.ended") {
      addStep(`next-${countedSteps.size}`, props.tokens as StepTokens | undefined);
      return;
    }

    if (type === "text") {
      const text = message.part?.text;
      if (typeof text === "string" && text.trim()) {
        push({ type: "delta", text: sawText ? `\n\n${text}` : text });
        sawText = true;
      }
      return;
    }

    if (type === "reasoning") {
      const step = thinkingStep(`thinking-${++thinkingCount}`, String(message.part?.text ?? ""));
      if (step) push(step);
      return;
    }

    if (type === "tool_use") {
      const part = message.part as { callID?: string; tool?: string; state?: { status?: string; input?: unknown; output?: unknown; error?: unknown } } | undefined;
      const status = part?.state?.status;
      const detailObj: Record<string, unknown> = {};
      if (part?.state?.input !== undefined) detailObj.arguments = part.state.input;
      if (part?.state?.output !== undefined) detailObj.output = typeof part.state.output === "string" ? part.state.output.slice(0, 8_000) : part.state.output;
      if (part?.state?.error !== undefined) detailObj.error = part.state.error;
      const detail = Object.keys(detailObj).length > 0 ? JSON.stringify(detailObj).slice(0, 8_000) : undefined;
      push({
        type: "step",
        id: String(part?.callID ?? part?.tool ?? "tool"),
        kind: "tool",
        title: String(part?.tool ?? "tool"),
        ...(detail ? { detail } : {}),
        status: status === "error" ? "error" : status === "completed" ? "done" : "running",
      });
      return;
    }

    if (type === "error") {
      const err = message.error;
      const msg = typeof err === "string" ? err : (err?.data?.message ?? err?.message ?? err?.name);
      clearTimeout(timer);
      finish(explainOpencodeError(msg || "OpenCode reported an error."));
      return;
    }

    if (type === "message.part.delta") {
      if (props.field === "text" && typeof props.delta === "string" && props.delta) {
        push({ type: "delta", text: props.delta });
      }
      return;
    }

    if (type === "message.part.updated") {
      const part = props.part as { id?: string; type?: string; text?: string; callID?: string; tool?: string; state?: { status?: string; input?: unknown; output?: unknown; error?: unknown }; tokens?: StepTokens } | undefined;
      if (!part) return;
      if (part.type === "step-finish") {
        addStep(String(part.id ?? `step-${countedSteps.size}`), part.tokens);
        return;
      }
      if (part.type === "text" && typeof part.text === "string" && part.text) {
        // Full text snapshots can duplicate deltas; skip to avoid double stream.
        return;
      }
      if (part.type === "tool") {
        const status = part.state?.status;
        const detailObj: Record<string, unknown> = {};
        if (part.state?.input !== undefined) detailObj.arguments = part.state.input;
        if (part.state?.output !== undefined) detailObj.output = typeof part.state.output === "string" ? part.state.output.slice(0, 8_000) : part.state.output;
        if (part.state?.error !== undefined) detailObj.error = part.state.error;
        const detail = Object.keys(detailObj).length > 0 ? JSON.stringify(detailObj).slice(0, 8_000) : undefined;
        push({
          type: "step",
          id: String(part.callID ?? part.tool ?? "tool"),
          kind: "tool",
          title: String(part.tool ?? "tool"),
          ...(detail ? { detail } : {}),
          status: status === "error" ? "error" : status === "completed" ? "done" : "running",
        });
      }
      return;
    }

    if (type === "session.next.tool.called" || type === "session.next.tool.success" || type === "session.next.tool.failed") {
      const tool = typeof props.tool === "string" ? props.tool : "tool";
      const id = String(props.callID ?? props.toolCallId ?? tool);
      const status =
        type === "session.next.tool.failed" ? "error" : type === "session.next.tool.success" ? "done" : "running";
      push({ type: "step", id, kind: "tool", title: tool, status });
      return;
    }

    if (type === "session.next.text.delta") {
      const delta = props.delta;
      if (typeof delta === "string" && delta) push({ type: "delta", text: delta });
      return;
    }

    if (type === "session.error") {
      const err = props.error as { message?: string } | string | undefined;
      const msg = typeof err === "string" ? err : err?.message;
      if (msg) push({ type: "error", message: msg });
      return;
    }

    if (type === "session.idle") {
      clearTimeout(timer);
      finish();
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
      const event = queue.shift()!;
      queuedBytes -= Buffer.byteLength(JSON.stringify(event));
      if (queuedBytes < 256 * 1024) (child as ChildProcess | null)?.stdout?.resume();
      yield event;
      if (event.type === "done" || event.type === "error") {
        clearTimeout(timer);
        unsubscribe();
        (child as ChildProcess | null)?.kill();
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
  } finally {clearTimeout(timer);unsubscribe();input.signal?.removeEventListener("abort",onAbort);killProcessTree(child);queue.length=0;}

}
