import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  appendSettledAssistantOnce,
  consumeCompletedThreadTurn,
  dismissThreadApproval,
  getActiveThreadTurn,
  reconcileMessagesForRunningTurn,
  startThreadTurn,
  stopThreadTurn,
  subscribeThreadTurn,
  type LiveTurnUiMessage,
} from "../src/lib/ui/agent-turn-store";

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  // 1. Unsubscribing (tab switch / thread switch / React <Activity> hide) MUST NOT abort an active turn.
  {
    let releaseStream!: () => void;
    let streamAborted = false;
    let notifications = 0;

    const fakeStream: NonNullable<Parameters<typeof startThreadTurn>[0]["stream"]> = async (
      _req,
      onDelta,
      signal,
      onFrame
    ) => {
      signal?.addEventListener("abort", () => {
        streamAborted = true;
      });
      onDelta("前半段回复。");
      onFrame?.({
        type: "step",
        step: {
          key: "step-1",
          kind: "tool",
          title: "tacos.list_project_updates",
          status: "running",
        },
      });
      onFrame?.({
        type: "approval",
        request: {
          requestId: "req-1",
          tool: "edit_doc",
          message: "Update summary",
          description: "Update summary doc",
          params: null,
        },
      });
      await new Promise<void>((resolve) => {
        releaseStream = resolve;
      });
      onFrame?.({
        type: "step",
        step: {
          key: "step-1",
          kind: "tool",
          title: "tacos.list_project_updates",
          status: "done",
        },
      });
      onDelta("后半段回复。");
      return "前半段回复。后半段回复。";
    };

    const unsub = subscribeThreadTurn("thread-bg", () => {
      notifications += 1;
    });
    const started = startThreadTurn({
      workspaceId: "ws-1",
      scope: "scope-1",
      threadId: "thread-bg",
      engine: "codex",
      model: "gpt-6.3",
      effort: "max",
      text: "项目历史能看到吗",
      startedAt: 1_700_000_000_000,
      baselineLastMessageId: "db-msg-2",
      stream: fakeStream,
    });
    assert.ok(started, "turn should start");
    await delay(25);
    assert.equal(streamAborted, false, "stream must stay alive");
    assert.ok(notifications > 0, "mounted listener should receive live updates");

    // Simulate user switching tabs or switching threads -> listener unsubscribes!
    unsub();
    const beforeBgCount = notifications;
    const midTurn = getActiveThreadTurn("thread-bg");
    assert.ok(midTurn, "turn must stay active after component unsubscribes");
    assert.equal(midTurn.approvals.length, 1);
    dismissThreadApproval("thread-bg", "req-1");
    assert.equal(getActiveThreadTurn("thread-bg")?.approvals.length, 0);

    // Stream finishes while user is away on another tab.
    releaseStream();
    await delay(25);
    assert.equal(streamAborted, false, "background completion must not have aborted");
    assert.equal(notifications, beforeBgCount, "unsubscribed listener must not be called");
    assert.equal(getActiveThreadTurn("thread-bg"), null, "finished turn must leave active map");

    // User returns to the tab -> consumes completion cleanly with full content & zero duplicate.
    const completed = consumeCompletedThreadTurn("thread-bg");
    assert.ok(completed, "completed turn handoff must be available on return");
    assert.equal(completed.status, "done");
    assert.equal(completed.error, null);
    assert.equal(completed.assistantMessage?.content, "前半段回复。后半段回复。");
    assert.equal(completed.assistantMessage?.steps[0]?.status, "done");
    assert.equal(consumeCompletedThreadTurn("thread-bg"), null, "handoff should be consumed once");
  }

  // 2. Explicit user Stop cancels cleanly with status="cancelled" and error=null (no red error banner).
  {
    let sawAbort = false;
    const fakeStream: NonNullable<Parameters<typeof startThreadTurn>[0]["stream"]> = async (
      _req,
      onDelta,
      signal
    ) => {
      onDelta("正在分析...");
      await new Promise<void>((_, reject) => {
        signal?.addEventListener("abort", () => {
          sawAbort = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
      return "";
    };

    const started = startThreadTurn({
      workspaceId: "ws-1",
      scope: "scope-1",
      threadId: "thread-stop",
      engine: "codex",
      model: "gpt-6.3",
      effort: "max",
      text: "帮我查一下",
      startedAt: 1_700_000_010_000,
      baselineLastMessageId: "db-1",
      stream: fakeStream,
    });
    assert.ok(started);
    await delay(10);
    assert.equal(stopThreadTurn("thread-stop"), true);
    await delay(20);
    assert.equal(sawAbort, true, "explicit user stop must abort the fetch");
    assert.equal(getActiveThreadTurn("thread-stop"), null);
    const completed = consumeCompletedThreadTurn("thread-stop");
    assert.equal(completed?.status, "cancelled");
    assert.equal(completed?.error, null, "user cancellation must not set an error string");
    assert.equal(completed?.assistantMessage?.content, "正在分析...");
  }

  // 3. Re-entering a running thread after SSR already persisted user + partial assistant row MUST NOT duplicate either!
  {
    const userMsg: LiveTurnUiMessage = {
      id: "local-100",
      role: "user",
      content: "项目历史能看到吗",
      createdAt: "2026-12-31T19:08:00.000Z",
      steps: [],
    };
    const liveMsg: LiveTurnUiMessage = {
      id: "streaming-100",
      role: "assistant",
      content: "能看到部分项目历史。",
      startedAt: 100,
      steps: [],
    };
    // Simulate clock skew: DB createdAt is 5 minutes earlier than client clock, yet baselineLastMessageId matches!
    const ssrMessages: LiveTurnUiMessage[] = [
      { id: "db-1", role: "user", content: "先看最新进展", createdAt: "2026-12-31T19:00:00.000Z", steps: [] },
      { id: "db-2", role: "assistant", content: "目前项目动态共 1 条。", createdAt: "2026-12-31T19:01:00.000Z", steps: [] },
      { id: "db-3", role: "user", content: "项目历史能看到吗", createdAt: "2026-12-31T19:03:00.000Z", steps: [] },
      { id: "db-4", role: "assistant", content: "能看到部分", createdAt: "2026-12-31T19:03:01.000Z", steps: [] },
    ];
    const reconciled = reconcileMessagesForRunningTurn(ssrMessages, {
      startedAt: 100,
      baselineLastMessageId: "db-2",
      userMessage: userMsg,
      liveMessage: liveMsg,
    });
    assert.deepEqual(
      reconciled.map((m) => `${m.id}:${m.role}`),
      ["db-1:user", "db-2:assistant", "db-3:user"],
      "must strip in-flight DB assistant row and keep single user message"
    );

    // Settled append must never duplicate if DB already hydrated db-4 or if streaming-100 was already appended.
    const withSettledOnce = appendSettledAssistantOnce(reconciled, liveMsg, "db-2", userMsg.content);
    assert.equal(withSettledOnce.length, 4);
    const withSettledTwice = appendSettledAssistantOnce(withSettledOnce, liveMsg, "db-2", userMsg.content);
    assert.equal(withSettledTwice.length, 4, "must not duplicate streaming message");
    const withDbAlreadyHydrated = appendSettledAssistantOnce(ssrMessages, liveMsg, "db-2", userMsg.content);
    assert.equal(withDbAlreadyHydrated.length, 4, "must not append settled message on top of hydrated DB reply");
  }

  // 4. Static regressions on agent-chat.tsx: no unmount abort, no mountedRef-gated state reset, no legacy failed-turn UI.
  {
    const agentChatPath = path.resolve(process.cwd(), "src/components/agent-chat.tsx");
    const source = fs.readFileSync(agentChatPath, "utf8");
    assert(!source.includes("failed-turn-actions"), "legacy failed-turn-actions bar must be removed");
    assert(!source.includes("Edit failed message"), "legacy Edit failed message button must be removed");
    assert(!source.includes("agent-failed-turn"), "legacy agent-failed-turn draft must be removed");
    assert(!source.includes("agent-failed-accepted"), "legacy agent-failed-accepted draft must be removed");
    assert(!source.includes("agent-failed-attachments"), "legacy agent-failed-attachments draft must be removed");
    assert(!source.includes("Send this request again?"), "legacy retry confirm modal must be removed");
    assert(!source.includes("The request started. Review its results"), "legacy failed hint text must be removed");
    assert(!source.includes("mountedRef"), "Conversation must not gate liveMessage/busy resets on mountedRef");
    assert(!source.includes("abort.current?.abort()"), "Conversation must not hold/abort component-scoped abort refs");
    assert(source.includes("stopThreadTurn("), "Composer stop button must cancel via stopThreadTurn");
  }

  console.log("check-agent-turn-lifecycle: ALL PASS");
}

void run().catch((error) => {
  console.error(error);
  process.exit(1);
});
