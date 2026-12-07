/**
 * Codex adapter protocol and persistence checks.
 * Run: npx tsx scripts/check-codex-adapter.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TurnEvent, TurnInput } from "../src/lib/harness/types";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-codex-check-"));
process.env.TACOS_DATA_DIR = path.join(root, "data");
process.env.TACOS_SEED_DEMO = "1";
const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

type Fixture = {
  events: Array<{ method: string; params: Record<string, unknown> }>;
  finish?: { method: string; params: Record<string, unknown> };
  delayMs?: number;
  resume?: "fail" | "wrong-id";
  submissionError?: boolean;
};

const fakeCodex = path.join(root, "codex-fixture.cjs");
fs.writeFileSync(fakeCodex, `#!/usr/bin/env node
const readline = require("node:readline");
const fixture = JSON.parse(Buffer.from(process.env.TACOS_CODEX_FIXTURE || "", "base64").toString("utf8"));
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === 1) send({ jsonrpc: "2.0", id: 1, result: {} });
  else if (message.id === 2 || message.id === 4) {
    require("node:fs").appendFileSync(process.env.TACOS_CODEX_WIRE, JSON.stringify(message) + "\\n");
    if (message.method === "thread/resume" && fixture.resume === "fail") {
      send({ jsonrpc: "2.0", id: message.id, error: { message: "session expired" } });
    } else {
      const id = message.method === "thread/resume" && fixture.resume !== "wrong-id" ? message.params.threadId : "native-thread";
      send({ jsonrpc: "2.0", id: message.id, result: { thread: { id } } });
    }
  } else if (message.id === 3) {
    require("node:fs").appendFileSync(process.env.TACOS_CODEX_WIRE, JSON.stringify(message) + "\\n");
    if (fixture.submissionError) return send({ jsonrpc: "2.0", id: 3, error: { message: "submission failed" } });
    for (const event of fixture.events) send({ jsonrpc: "2.0", method: event.method, params: event.params });
    if (fixture.finish) setTimeout(() => send({ jsonrpc: "2.0", method: fixture.finish.method, params: fixture.finish.params }), fixture.delayMs ?? 20);
  }
});
`);
fs.chmodSync(fakeCodex, 0o755);

const completed = (items: Record<string, unknown>[] = [], status = "completed", error?: unknown) => ({
  method: "turn/completed",
  params: { turn: { status, error, items } },
});

async function main() {
  const { getHarnessAdapter } = await import("../src/lib/harness");
  const { clearHarnessDetectCache } = await import("../src/lib/harness/detect-bin");
  const { openCodexTurn } = await import("../src/lib/harness/adapters/codex-turn");
  const { turnEventsToSse } = await import("../src/lib/harness/sse");

  const adapter = getHarnessAdapter("codex");
  assert(adapter, "codex adapter missing");
  assert(typeof adapter.openTurn === "function", "openTurn missing");
  assert(!read("src/lib/harness/adapters/codex.ts").includes("notImplementedTurn"), "still stub");

  const turn = read("src/lib/harness/adapters/codex-turn.ts");
  for (const key of [
    "mcpServer/elicitation/request",
    "codex_approval_kind",
    "item/reasoning/summaryPartAdded",
    "item/reasoning/summaryTextDelta",
    "item/reasoning/textDelta",
    'turn?.status === "inProgress"',
    'turn?.status === "interrupted"',
    "The turn was cancelled.",
    "summary_text",
    "raw_content",
  ]) assert(turn.includes(key), `missing Codex protocol key: ${key}`);

  const route = read("src/app/api/ai/chat/route.ts");
  assert(route.includes('getHarnessAdapter("codex")'), "route must use codex adapter");
  assert(route.includes("turnEventsToSse"), "route must map turn events to SSE");
  assert(route.includes("await releaseChatTurn(threadId, actorId)"), "turn end must await lock release");
  const threadsSource = read("src/lib/agent-threads.ts");
  assert(!threadsSource.includes('row.visibility !== "shared"'), "private chats must use the turn lock");
  const recordSource = read("src/lib/agent-turn-record.ts");
  assert(recordSource.includes('title: "Agent turn failed"'), "failed turns must persist a terminal step");
  assert(recordSource.includes("await turn.onEnd?.()"), "onEnd must be awaited");

  process.env.TACOS_CODEX_BIN = fakeCodex;
  const wirePath = path.join(root, "wire.jsonl");
  process.env.TACOS_CODEX_WIRE = wirePath;
  clearHarnessDetectCache();
  const input: TurnInput = {
    sessionId: "check-thread",
    cwd: root,
    prompt: { system: "Test system", body: "Test prompt" },
    model: null,
    approval: "ask",
    mcp: null,
    isTurnApproved: () => false,
    waitForApproval: async () => "deny",
    timeoutMs: 3_000,
  };

  async function collect(fixture: Fixture, signal?: AbortSignal, overrides?: Partial<TurnInput>): Promise<TurnEvent[]> {
    process.env.TACOS_CODEX_FIXTURE = Buffer.from(JSON.stringify(fixture)).toString("base64");
    const events: TurnEvent[] = [];
    for await (const event of openCodexTurn({ ...input, signal, ...overrides })) events.push(event);
    return events;
  }

  const reasoning = await collect({
    events: [
      { method: "item/started", params: { item: { id: "r1", type: "reasoning", summary: [], content: [] } } },
      { method: "item/reasoning/summaryPartAdded", params: { itemId: "r1", summaryIndex: 0 } },
      { method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", summaryIndex: 0, delta: "Check " } },
      { method: "item/reasoning/textDelta", params: { itemId: "r1", contentIndex: 0, delta: "raw reasoning" } },
      { method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", summaryIndex: 0, delta: "the result" } },
      { method: "item/completed", params: { item: { id: "r1", type: "reasoning", summary: ["Check the result"], content: ["raw reasoning"] } } },
      { method: "item/agentMessage/delta", params: { itemId: "m1", delta: "Done" } },
    ],
    finish: completed(),
  });
  // Usage on a resumed thread (numbers from the 12-07 live run): `total` runs for the whole thread,
  // `last` is one request. The turn reports only its own requests, once each, cache included.
  const breakdown = (input: number, cached: number, output: number) => ({ totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0 });
  const tokenUsage = (total: ReturnType<typeof breakdown>, last: ReturnType<typeof breakdown>) => ({ method: "thread/tokenUsage/updated", params: { threadId: "t", turnId: "u", tokenUsage: { total, last, modelContextWindow: null } } });
  const metered = await collect({
    events: [
      // On resume the thread repeats its saved usage before the turn starts.
      tokenUsage(breakdown(31154, 27264, 42), breakdown(31154, 27264, 42)),
      { method: "turn/started", params: { turn: { id: "u" } } },
      tokenUsage(breakdown(46799, 42624, 47), breakdown(15645, 15360, 5)),
      tokenUsage(breakdown(46799, 42624, 47), breakdown(15645, 15360, 5)),
      tokenUsage(breakdown(62799, 57624, 54), breakdown(16000, 15000, 7)),
      { method: "item/agentMessage/delta", params: { itemId: "m1", delta: "Done" } },
    ],
    finish: completed(),
  });
  const turnUsage = metered.filter((event) => event.type === "usage").at(-1);
  assert(turnUsage?.type === "usage" && turnUsage.usage.inputTokens === 15645 + 16000 && turnUsage.usage.cachedTokens === 15360 + 15000 && turnUsage.usage.outputTokens === 12,
    `a resumed turn reports its own requests, not the thread total, with the cache (${JSON.stringify(turnUsage)})`);

  const { planResume, snapshotDigest } = await import("../src/lib/harness/continuity");
  const { attachTurnFiles } = await import("../src/lib/harness/turn-files");
  // What a resumed session gets: only what it missed, the snapshot only when it changed.
  const history = [
    { id: "m1", role: "user" as const, content: "first question" },
    { id: "m2", role: "assistant" as const, content: "first answer" },
    { id: "m3", role: "user" as const, content: "asked Pi" },
    { id: "m4", role: "assistant" as const, content: "Pi answered" },
  ];
  const state = (throughId: string | null, digest = snapshotDigest("snap"), scope = "u1") => ({ sessionId: "saved-id", throughId, contextDigest: digest, scope });
  const plan = (s: ReturnType<typeof state> | null, context = "snap") => planResume({ state: s, scope: "u1", history, context, message: "new question" });
  assert(plan(null).nativeSessionId === null, "no saved session starts a new one");
  assert(plan(state(null)).nativeSessionId === null, "a session whose position is unknown is not resumed");
  assert(plan(state("gone")).nativeSessionId === null, "a position outside the history starts fresh");
  assert(plan(state("m4", undefined, "u2")).nativeSessionId === null, "another person's session is not resumed");
  const caught = plan(state("m4"));
  assert(caught.nativeSessionId === "saved-id" && caught.missed === 0, "an up-to-date session resumes");
  assert(caught.resumeBody === "New message from the user:\nnew question", `nothing but the message when nothing changed (${caught.resumeBody})`);
  const behind = plan(state("m2"), "snap2");
  assert(behind.missed === 2 && behind.resumeBody!.includes("asked Pi") && behind.resumeBody!.includes("Pi answered"), "missed messages are sent");
  assert(!behind.resumeBody!.includes("first answer"), "what the session saw is not sent again");
  assert(behind.resumeBody!.includes("snap2") && behind.contextDigest === snapshotDigest("snap2"), "a changed snapshot is sent");

  const attachment = path.join(root, "fixture.txt");
  fs.writeFileSync(attachment, "FILE CONTENT");
  const attached = attachTurnFiles("codex", { system: "rules", body: "old history; new question", resumeBody: "fresh context; new question" },
    [{ name: "fixture.txt", path: attachment }]);
  for (const [mode, methods, expected] of [
    ["new", "thread/start,turn/start", "old history; new question"],
    ["resume", "thread/resume,turn/start", "fresh context; new question"],
    ["fail", "thread/resume,thread/start,turn/start", "old history; new question"],
    ["wrong-id", "thread/resume,thread/start,turn/start", "old history; new question"],
    ["submit-error", "thread/resume,turn/start", "fresh context; new question"],
  ] as const) {
    fs.writeFileSync(wirePath, "");
    const phases: string[] = [];
    const events = await collect({
      events: [{ method: "turn/started", params: {} }, { method: "item/agentMessage/delta", params: { delta: "ok" } }],
      finish: completed(),
      resume: mode === "fail" || mode === "wrong-id" ? mode : undefined,
      submissionError: mode === "submit-error",
    }, undefined, {
      ...attached, nativeSessionId: mode === "new" ? null : "saved-id",
      images: [{ name: "fixture.png", path: "/synthetic.png", mime: "image/png" }],
      skills: [{ name: "fixture", path: "/synthetic-skill" }],
      markCodexPhase: (phase) => phases.push(phase),
    });
    const wire = fs.readFileSync(wirePath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert(wire.map((frame) => frame.method).join(",") === methods, `${mode}: unexpected RPC order or replay`);
    const inputs = wire.at(-1).params.input;
    assert(inputs[0].text === expected + '\n\n<attached-file name="fixture.txt">\nFILE CONTENT\n</attached-file>', `${mode}: incorrect chat body`);
    assert(inputs[1].type === "localImage" && inputs[2].type === "skill", `${mode}: lost image/skill`);
    assert(phases.includes("turn_sent") && phases.includes("codex_finished"), `${mode}: missing phase timing`);
    assert(phases.includes("first_answer_delta") === (mode !== "submit-error"), `${mode}: incorrect first-answer timing`);
    assert(events.some((event) => event.type === "error") === (mode === "submit-error"), `${mode}: unexpected outcome`);
  }

  const thinking = reasoning.filter(
    (event): event is Extract<TurnEvent, { type: "step" }> => event.type === "step" && event.kind === "thinking"
  );
  assert(thinking.length === 2, "reasoning must emit one running and one done step");
  assert(thinking[0]?.status === "running" && thinking[1]?.status === "done", "reasoning lifecycle");
  assert(thinking[1]?.detail === "Check the result", "reasoning summary must win over raw content");
  assert(reasoning.filter((event) => event.type === "delta").map((event) => event.text).join("") === "Done", "agent delta");
  assert(!reasoning.some((event) => event.type === "error"), "reasoning fixture must succeed");

  const twoMessages = await collect({
    events: [
      { method: "item/agentMessage/delta", params: { itemId: "m4", delta: "I will ask Sam." } },
      { method: "item/agentMessage/delta", params: { itemId: "m5", delta: "@sam what is it?" } },
    ],
    finish: completed(),
  });
  assert(twoMessages.filter((event) => event.type === "delta").map((event) => event.text).join("") === "I will ask Sam.\n\n@sam what is it?", "two agent messages in one turn are kept apart");

  const summaryFallback = await collect({
    events: [
      { method: "item/completed", params: { item: { id: "r2", type: "reasoning", summary_text: [{ type: "summary_text", text: "Summary fallback" }], raw_content: [{ type: "reasoning_text", text: "Raw fallback" }] } } },
      { method: "item/agentMessage/delta", params: { itemId: "m2", delta: "ok" } },
    ],
    finish: completed(),
  });
  assert(summaryFallback.some((event) => event.type === "step" && event.detail === "Summary fallback"), "summary_text fallback");

  const rawFallback = await collect({
    events: [
      { method: "item/completed", params: { item: { id: "r3", type: "reasoning", raw_content: [{ type: "reasoning_text", text: "Raw only" }] } } },
      { method: "item/agentMessage/delta", params: { itemId: "m3", delta: "ok" } },
    ],
    finish: completed(),
  });
  assert(rawFallback.some((event) => event.type === "step" && event.detail === "Raw only"), "raw_content fallback");

  for (const [status, expected] of [
    ["completed", null],
    ["failed", "provider failed"],
    ["interrupted", "interrupted"],
    ["mystery", "unknown turn status"],
  ] as const) {
    const events = await collect({
      events: [{ method: "item/agentMessage/delta", params: { itemId: "status", delta: "partial" } }],
      finish: completed([], status, status === "failed" ? { message: expected } : undefined),
    });
    const error = events.find(
      (event): event is Extract<TurnEvent, { type: "error" }> => event.type === "error"
    );
    if (expected) {
      assert(error && error.message.includes(expected), `${status} must fail`);
      assert(events.at(-1) === error, `${status} must end with one error`);
    } else {
      assert(!error, "completed must succeed");
      assert(events.at(-1)?.type === "done", "completed must end once");
    }
  }

  const inProgress = await collect({
    events: [
      completed([], "inProgress"),
      { method: "item/agentMessage/delta", params: { itemId: "late", delta: "late reply" } },
    ],
    finish: completed(),
  });
  assert(inProgress.some((event) => event.type === "delta" && event.text === "late reply"), "inProgress must keep waiting");
  assert(!inProgress.some((event) => event.type === "error"), "later completion must succeed");

  const finalOnly = await collect({
    events: [
      { method: "item/completed", params: { item: { id: "m1", type: "agentMessage", text: "first" } } },
      { method: "item/completed", params: { item: { id: "m2", type: "agentMessage", content: [{ type: "output_text", text: "second" }] } } },
    ],
    finish: completed([
      { id: "m3", type: "agentMessage", text: "turn first" },
      { id: "m4", type: "agentMessage", content: [{ type: "output_text", text: "turn " }, { type: "output_text", text: "last" }] },
    ]),
  });
  assert(finalOnly.filter((event) => event.type === "delta").map((event) => event.text).join("") === "turn last", "final-only fallback must use the last message once");

  const beforeAbort = new AbortController();
  beforeAbort.abort();
  const abortedBefore = await collect({ events: [] }, beforeAbort.signal);
  const beforeError = abortedBefore.find(
    (event): event is Extract<TurnEvent, { type: "error" }> => event.type === "error"
  );
  assert(beforeError?.message.includes("cancelled"), "abort before streaming must report cancellation");

  process.env.TACOS_CODEX_FIXTURE = Buffer.from(JSON.stringify({ events: [{ method: "item/agentMessage/delta", params: { itemId: "abort", delta: "partial" } }] })).toString("base64");
  const afterAbort = new AbortController();
  const iterator = openCodexTurn({ ...input, signal: afterAbort.signal })[Symbol.asyncIterator]();
  const abortedAfter: TurnEvent[] = [];
  for (;;) {
    const next = await iterator.next();
    assert(!next.done, "abort fixture must stream before cancellation");
    abortedAfter.push(next.value);
    if (next.value.type === "delta") break;
  }
  afterAbort.abort();
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    abortedAfter.push(next.value);
  }
  const afterError = abortedAfter.find(
    (event): event is Extract<TurnEvent, { type: "error" }> => event.type === "error"
  );
  assert(afterError?.message.includes("cancelled"), "abort after streaming must report cancellation");

  const { getDb } = await import("../src/db/client");
  const { projects, users } = await import("../src/db/schema");
  const threads = await import("../src/lib/agent-threads");
  const { recordTurn } = await import("../src/lib/agent-turn-record");
  const db = getDb();
  const [project] = await db.select().from(projects).limit(1);
  const [user] = await db.select().from(users).limit(1);
  assert(project && user, "fixture database must seed a project and user");
  const thread = await threads.startAgentThread({ workspaceId: project.workspaceId, projectId: project.id, visibility: "private", engine: "codex", userId: user.id });
  await threads.claimChatTurn(thread.id, user.id);
  const failedMessage = await threads.appendAgentMessage({ threadId: thread.id, role: "assistant", content: "" });
  let ended = 0;
  async function* failedEvents(): AsyncGenerator<TurnEvent> {
    yield { type: "step", id: "failed-command", kind: "command", title: "fixture command", status: "running" };
    yield { type: "delta", text: "partial reply" };
    yield { type: "error", message: "fixture failure" };
  }
  const failedReader = recordTurn(turnEventsToSse(failedEvents()), {
    threadId: thread.id,
    messageId: failedMessage,
    onEnd: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      ended++;
      await threads.releaseChatTurn(thread.id, user.id);
    },
  }).getReader();
  while (!(await failedReader.read()).done) {
    /* consume the recorded stream */
  }
  assert(ended === 1, "onEnd must run exactly once");
  await threads.claimChatTurn(thread.id, user.id);
  await threads.releaseChatTurn(thread.id, user.id);
  const failedDetail = await threads.getAgentThread(project.workspaceId, user.id, thread.id);
  const persisted = failedDetail.messages.find((message) => message.id === failedMessage);
  assert(persisted?.content === "partial reply", "failed partial reply must persist");
  assert(persisted?.steps.some((step) => step.status === "error" && step.detail === "fixture failure"), "failed turn must persist its error step");
  assert(persisted?.steps.some((step) => step.title === "fixture command" && step.status === "error"), "failed turn must close running steps");
  assert(!persisted?.steps.some((step) => step.status === "running"), "failed turn must not leave running steps");

  const emptyThread = await threads.startAgentThread({ workspaceId: project.workspaceId, projectId: project.id, visibility: "private", engine: "codex", userId: user.id });
  const emptyMessage = await threads.appendAgentMessage({ threadId: emptyThread.id, role: "assistant", content: "" });
  async function* emptyEvents(): AsyncGenerator<TurnEvent> {
    yield { type: "done" };
  }
  const emptyReader = recordTurn(turnEventsToSse(emptyEvents()), { threadId: emptyThread.id, messageId: emptyMessage }).getReader();
  while (!(await emptyReader.read()).done) {
    /* consume the recorded stream */
  }
  const emptyDetail = await threads.getAgentThread(project.workspaceId, user.id, emptyThread.id);
  assert(!emptyDetail.messages.some((message) => message.id === emptyMessage), "clean empty success must not leave an empty assistant message");

  const unfinishedThread = await threads.startAgentThread({ workspaceId: project.workspaceId, projectId: project.id, visibility: "private", engine: "codex", userId: user.id });
  const unfinishedMessage = await threads.appendAgentMessage({ threadId: unfinishedThread.id, role: "assistant", content: "" });
  async function* unfinishedEvents(): AsyncGenerator<TurnEvent> {
    yield { type: "step", id: "unfinished-command", kind: "command", title: "unfinished command", status: "running" };
    yield { type: "done" };
  }
  const unfinishedReader = recordTurn(turnEventsToSse(unfinishedEvents()), { threadId: unfinishedThread.id, messageId: unfinishedMessage }).getReader();
  while (!(await unfinishedReader.read()).done) {
    /* consume the recorded stream */
  }
  const unfinishedDetail = await threads.getAgentThread(project.workspaceId, user.id, unfinishedThread.id);
  const unfinished = unfinishedDetail.messages.find((message) => message.id === unfinishedMessage);
  assert(unfinished?.steps.some((step) => step.title === "unfinished command" && step.status === "done"), "clean success must close an unfinished running step");
  assert(!unfinished?.steps.some((step) => step.status === "running"), "clean success must not leave running steps");

  const cancelledThread = await threads.startAgentThread({ workspaceId: project.workspaceId, projectId: project.id, visibility: "private", engine: "codex", userId: user.id });
  await threads.claimChatTurn(cancelledThread.id, user.id);
  const cancelledMessage = await threads.appendAgentMessage({ threadId: cancelledThread.id, role: "assistant", content: "" });
  let upstreamCancelled = 0;
  let upstreamPulls = 0;
  let cancelEnded = 0;
  let releaseUpstreamCancellation!: () => void;
  const upstreamCancellation = new Promise<void>((resolve) => {
    releaseUpstreamCancellation = resolve;
  });
  const encoder = new TextEncoder();
  const cancelledUpstream = new ReadableStream<Uint8Array>({
    start(controller) {
      const step = { key: "cancelled-command", kind: "command", title: "cancelled command", status: "running" };
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ tacos: { type: "step", step } })}\n\n`));
    },
    pull() {
      upstreamPulls++;
    },
    cancel() {
      upstreamCancelled++;
      return upstreamCancellation;
    },
  }, { highWaterMark: 0 });
  const cancelledReader = recordTurn(cancelledUpstream, {
    threadId: cancelledThread.id,
    messageId: cancelledMessage,
    onEnd: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      cancelEnded++;
      await threads.releaseChatTurn(cancelledThread.id, user.id);
    },
  }).getReader();
  await cancelledReader.read();
  const pendingRead = cancelledReader.read();
  while (upstreamPulls === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  const cancellation = cancelledReader.cancel();
  const settleStarted = Date.now();
  while (cancelEnded === 0 && Date.now() - settleStarted < 5_000) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert(cancelEnded === 1, "cancellation must settle while upstream cancellation is pending");
  releaseUpstreamCancellation();
  await cancellation;
  assert(upstreamCancelled === 1, "cancellation must reach the upstream stream");
  assert(cancelEnded === 1, "cancellation must end exactly once");
  assert((await pendingRead).done, "a pending read must close when cancelled");
  assert((await cancelledReader.read()).done, "cancelled reader must be closed");
  assert(cancelEnded === 1, "reading a cancelled stream must not end twice");
  await threads.claimChatTurn(cancelledThread.id, user.id);
  await threads.releaseChatTurn(cancelledThread.id, user.id);
  const cancelledDetail = await threads.getAgentThread(project.workspaceId, user.id, cancelledThread.id);
  const cancelled = cancelledDetail.messages.find((message) => message.id === cancelledMessage);
  assert(cancelled?.content === "", "cancellation without text must not invent an assistant reply");
  assert(cancelled?.steps.some((step) => step.title === "cancelled command" && step.status === "error"), "cancellation must close running steps");
  assert(cancelled?.steps.some((step) => step.title === "Agent turn failed" && step.status === "error" && step.detail === "The turn was cancelled."), "cancellation must persist its terminal error");
  assert(!cancelled?.steps.some((step) => step.status === "running"), "cancellation must not leave running steps");

  delete process.env.TACOS_CODEX_BIN;
  clearHarnessDetectCache();
  const detect = adapter.detect();
  console.log(`check-codex-adapter: pass (installed=${detect.installed} ready=${detect.ready} version=${detect.version ?? "null"})`);
}

main()
  .catch((err) => {
    console.error("check-codex-adapter: fail -", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
