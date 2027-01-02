"use client";
import { HEADER_INSET } from "@/lib/page-chrome";

import { listThreadTasksAction, loadAgentHistoryAction, loadAgentStepDetailAction } from "@/app/agent-actions";
import { ThreadSidebar, type SidebarViewer } from "@/components/thread-sidebar";
import { ThreadMenu } from "@/components/thread-menu";
import { AgentInspector, extractThreadOutputs, type InspectorMemoryItem, type InspectorPageRef } from "@/components/agent-inspector";
import { AgentTurnScrubber } from "@/components/agent-turn-scrubber";
import { AgentFace } from "@/components/team-view";
import { AssigneeAvatar } from "@/components/issue-table";
import { HarnessGlyph } from "@/components/agent-harness-glyph";
import { PermissionModeChip } from "@/components/agent-permission-chip";
import type { LatestThreadUsage } from "@/lib/agent-usage";
import { useStoredJson } from "@/lib/use-stored-json";
import { persistDraft, useDraft } from "@/lib/ui/draft-store";
import { readJson } from "@/lib/ui/request";
import { useAgentModelChoices } from "@/lib/ui/agent-model-choices";
import { copyText, shouldTreatPasteAsFiles } from "@/lib/ui/clipboard";
import {
  appendSettledAssistantOnce,
  consumeCompletedThreadTurn,
  dismissThreadApproval,
  getActiveThreadTurn,
  purgeLegacyFailedDrafts,
  reconcileMessagesForRunningTurn,
  startThreadTurn,
  stopThreadTurn,
  subscribeThreadTurn,
  useRunningThreadIds,
  type LiveTurnUiMessage,
} from "@/lib/ui/agent-turn-store";
import { LIVE_EVENT } from "@/components/live-refresh";

import { createContext,useContext,useCallback,memo, Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Brain,
  EyeOff,
  FileText,
  Folder,
  GitBranch,
  Globe,
  Info,
  Loader2,
  Package,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Share2,
  Shield,
  Sparkles,
  Square,
  Terminal,
  Undo2,
  User,
  Wrench,
  X,
  List,
  LoaderCircle,
} from "lucide-react";
import { ProjectIcon, StatusIcon } from "@/components/icons";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import { useUI } from "@/components/ui-context";
import { ThreadGeneratedTasks } from "@/components/thread-generated-tasks";
import {
  Markdown,
  type ArtifactContext,
  type ArtifactRefEntry,
  type IssueContext,
  type IssueRefEntry,
  type PageContext,
} from "@/components/markdown";
import { commandsForHarness, isLocalTacosCommand, parseLeadingSlashCommand } from "@/lib/harness/commands";
import type { HarnessCommand } from "@/lib/harness/types";
import {
  AGENT_ATTACHMENT_MAX_COUNT,
  AGENT_DRAFT_PAGE,
  messageWithAttachments,
  splitAttachments,
  type AgentAttachment,
} from "@/lib/agent-attachments.shared";
import {
  BASE_SYSTEM_PROMPT_TOKENS,
  estimateTextTokens,
  inferContextWindow,
} from "@/lib/agent-context.shared";
import { uploadPageFile } from "@/lib/upload-client";
import { rememberHarness, type AgentApprovalCard, type AgentStepFrame } from "@/lib/ai-client";
import {
  forkAgentThreadFromMessageAction,
  setAgentThreadApprovalAction,
  setAgentThreadEngineAction,
  setAgentThreadModelAction,
  setAgentThreadPinnedAction,
  setAgentThreadProjectAction,
  startAgentThreadAction,
  getHarnessSubscriptionAction,
  previewHarnessSwitchAction,
} from "@/app/agent-actions";
import {
  AGENT_APPROVALS,
  AGENT_ENGINE_IDS,
  nativeEffortLabel,
  type AgentEngineId,
  type AgentHarnessOption,
  type AgentSkill,
  type CodexModel,
} from "@/lib/ai-constants";
import type { AgentApproval, AgentThread, AgentThreadDetail, HarnessNote, ThreadTask } from "@/lib/agent-threads";
import { HARNESS_LABEL, harnessAccount } from "@/lib/org/harness-labels";
import type { MyAgentHeader, MyAgentRowState, MyAgentThreadView } from "@/lib/org/my-agent";
import type { Suggestion } from "@/lib/org/proactive";
import { translateApprovalMessage } from "@/lib/org/candidate-i18n";
import { formatPersonalAutomationTitle } from "@/lib/org/personal-automation-text";
import { formatAgentStep, groupAgentSteps, type GroupedStepItem, type StepIconKind } from "@/lib/agent-step-format";
import type { Status } from "@/lib/issues";
import { addRunInstructionAction, dismissSuggestionAction, forgetMemoryAction, letItDoItAction, stopAgentRunAction } from "@/app/my-agent-actions";
import { shareMachineSkillAction } from "@/app/skill-actions";
import { interpolate, useLocale, useT } from "@/components/i18n-context";
import { MyAgentSettingsDialog, useMyAgentSettingsHref } from "@/components/my-agent-settings";

type ProjectOption = { id: string; name: string; key: string; color: string; icon?: string | null };

type UiMessage = LiveTurnUiMessage;

// H11: a turn on another harness than the last reply starts with a divider that says who
// answers, which account it spends and how much of the conversation it was given.
function accountText(t: ReturnType<typeof useT>, account: HarnessNote["account"], label: string) {
  return account === "api" ? t("your API") : account === "sign-in" ? t("{harness} sign-in", { harness: label }) : t("{harness}'s own setup", { harness: label });
}

function HarnessDivider({ testId, parts }: { testId: string; parts: (string | null)[] }) {
  return (
    <div data-testid={testId} className="flex items-center gap-3 text-meta tabular-nums text-muted">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="text-center">{parts.filter(Boolean).join(" · ")}</span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

function SavedHarnessDivider({ note }: { note: HarnessNote }) {
  const t = useT();
  const count = String(note.sent);
  const label = t(HARNESS_LABEL[note.engine] ?? note.label);
  const sent = note.resumed
    ? note.sent ? t("continued its own session and got the {count} messages it missed", { count }) : t("continued its own session")
    : note.summary ? t("sent a summary and {count} earlier messages", { count }) : t("sent {count} earlier messages", { count });
  return <HarnessDivider testId="harness-divider" parts={[t("{harness} answered from here", { harness: label }), accountText(t, note.account, label), sent]} />;
}

function PendingHarnessDivider({ engine, model, preview }: { engine: string; model: string; preview: { resumed: boolean; missed: number } | null }) {
  const t = useT();
  const label = t(HARNESS_LABEL[engine] ?? engine);
  const next = !preview
    ? null
    : preview.resumed
      ? preview.missed ? t("continues its own session and gets the {count} messages it missed", { count: String(preview.missed) }) : t("continues its own session")
      : t("starts a new session with this chat's history");
  return <HarnessDivider testId="harness-divider-pending" parts={[t("{harness} answers next", { harness: label }), accountText(t, harnessAccount(engine, model), label), next]} />;
}

type OptimisticFirstTurn = {
  threadId: string;
  startedAt: number;
  createdAt: string;
  text: string;
  attachments: AgentAttachment[];
  engine: AgentEngineId;
  model: string;
  effort: string;
};

type OptimisticLaunch = {
  startedAt: number;
  createdAt: string;
  title: string;
  projectId: string;
  engine: AgentEngineId;
  model: string;
  effort: string;
  approval: AgentApproval;
  temporary: boolean;
  text: string;
  attachments: AgentAttachment[];
};

const availableEngines = (engines: AgentHarnessOption[]) => engines.filter((option) => option.available);


const WORK_SUGGESTIONS = [
  "Create tasks for the next milestone",
  "Update the overview with what shipped",
  "Comment a status update on the open tasks",
];

function toUi(thread: AgentThreadDetail | null): UiMessage[] {
  if (!thread) return [];
  return thread.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt,
    author: message.role === "user" && !message.fromViewer ? (message.authorName ?? null) : null,
    engine: message.engine,
    harnessNote: message.harnessNote,
    steps: message.steps.map((step) => ({
      key: step.id,
      kind: step.kind,
      title: step.title,
      target: step.target,
      detail: step.detail ?? undefined,
      detailAvailable:step.detailAvailable,
      status: step.status,
      contentOffset: step.contentOffset ?? null,
    })),
  }));
}

// Steps store JSON on purpose (commands carry cwd/exit code/output, tool calls carry
// arguments and results); the transcript shows the useful part first.
function stepDetail(step: AgentStepFrame): string {
  if (!step.detail) return "";
  try {
    const parsed = JSON.parse(step.detail) as { output?: unknown };
    if (typeof parsed.output === "string" && parsed.output.trim()) return parsed.output;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return step.detail;
  }
}

type AssistantBlock =
  | { type: "text"; text: string }
  | { type: "steps"; steps: AgentStepFrame[] };

function isVisibleStep(step: AgentStepFrame): boolean {
  const blankThinking =
    step.kind === "thinking" &&
    !step.detail &&
    !step.detailAvailable &&
    (!step.title.trim() || step.title === "Thinking…");
  if (blankThinking) return false;
  // design-final p04/04: a completed remember call renders as its own RememberCard below the reply.
  if (/(^|\.)remember$/.test(step.title) && step.status === "done") return false;
  return true;
}

/**
 * Interleave assistant prose and tool/thinking steps in the exact chronological order they
 * streamed in, using each step's `contentOffset` (legacy rows without an offset default to 0).
 * Thinking blocks flushed after the final text (e.g. historical Pi `message_end` rows whose
 * `contentOffset === content.length`) are pulled back ahead of the answer they reasoned about.
 */
function buildAssistantTimeline(content: string, steps: AgentStepFrame[]): AssistantBlock[] {
  const visible = steps.filter(isVisibleStep);
  if (visible.length === 0) {
    return content.trim() ? [{ type: "text", text: content }] : [];
  }
  const offsets = visible.map((step) =>
    typeof step.contentOffset === "number" && step.contentOffset >= 0
      ? Math.min(content.length, step.contentOffset)
      : 0
  );
  if (content.trim().length > 0) {
    // Any trailing thinking-only steps recorded at the very end of the final reply belong
    // ahead of that reply segment, never underneath it.
    let tailStart = visible.length;
    while (
      tailStart > 0 &&
      visible[tailStart - 1]!.kind === "thinking" &&
      offsets[tailStart - 1]! >= content.length
    ) {
      tailStart -= 1;
    }
    if (tailStart < visible.length) {
      const anchorOffset = tailStart > 0 ? offsets[tailStart - 1]! : 0;
      for (let i = tailStart; i < visible.length; i += 1) {
        offsets[i] = anchorOffset;
      }
    }
  }
  const blocks: AssistantBlock[] = [];
  let cursor = 0;
  for (let i = 0; i < visible.length; i += 1) {
    const step = visible[i]!;
    const offset = Math.max(cursor, offsets[i]!);
    if (offset > cursor) {
      const slice = content.slice(cursor, offset).trim();
      if (slice) blocks.push({ type: "text", text: slice });
      cursor = offset;
    }
    const prev = blocks[blocks.length - 1];
    if (prev && prev.type === "steps") {
      prev.steps.push(step);
    } else {
      blocks.push({ type: "steps", steps: [step] });
    }
  }
  if (cursor < content.length) {
    const tail = content.slice(cursor).trim();
    if (tail) blocks.push({ type: "text", text: tail });
  }
  return blocks;
}

type ProcessEntry =
  | { kind: "thinking"; key: string; steps: AgentStepFrame[] }
  | { kind: "tool"; key: string; group: GroupedStepItem };

function buildProcessEntries(steps: AgentStepFrame[], t: ReturnType<typeof useT>): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  let toolBatch: AgentStepFrame[] = [];
  const flushTools = () => {
    if (toolBatch.length === 0) return;
    for (const group of groupAgentSteps(toolBatch, t)) {
      entries.push({ kind: "tool", key: group.key, group });
    }
    toolBatch = [];
  };
  for (const step of steps) {
    if (step.kind === "thinking") {
      flushTools();
      const prev = entries[entries.length - 1];
      if (prev && prev.kind === "thinking") {
        prev.steps.push(step);
      } else {
        entries.push({ kind: "thinking", key: step.key, steps: [step] });
      }
    } else {
      toolBatch.push(step);
    }
  }
  flushTools();
  return entries;
}

function ThinkingMergedRow({ steps }: { steps: AgentStepFrame[] }) {
  const context = useContext(StepContext);
  const t = useT();
  const [loadedMap, setLoadedMap] = useState<Record<string, string | null>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const isStreaming = steps.some((step) => step.status === "running");
  const open = userExpanded ?? isStreaming;

  const loadAll = useCallback(() => {
    if (!context) return;
    for (const step of steps) {
      if (step.detail || !step.detailAvailable || step.key in loadedMap) continue;
      void loadAgentStepDetailAction(context.workspaceId, context.threadId, step.key)
        .then((result) => {
          if (result.ok) {
            setLoadedMap((prev) => ({ ...prev, [step.key]: result.data }));
            setLoadError(null);
          } else {
            setLoadError(result.error);
          }
        })
        .catch(() => setLoadError("Could not load details."));
    }
  }, [context, steps, loadedMap]);

  const toggle = () => {
    const next = !open;
    setUserExpanded(next);
    if (next) loadAll();
  };

  const parts = steps
    .map((step) => {
      const detail = step.key in loadedMap ? loadedMap[step.key] : step.detail;
      return (detail ?? step.title ?? "").trim();
    })
    .filter(Boolean);
  const combinedBody = parts.join("\n\n---\n\n");
  const showBody = open && Boolean(loadError || combinedBody);

  return (
    <div className="min-w-0" data-testid="thinking-step">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-1.5 py-0.5 -ml-1.5 text-small leading-[1.4] text-faint transition-colors hover:bg-surface hover:text-text"
      >
        <ChevronRight
          size={12}
          className={`shrink-0 text-faint transition-transform duration-200 ${open ? "rotate-90" : ""}`}
        />
        {isStreaming ? (
          <Loader2 size={11} className="shrink-0 animate-spin text-muted" />
        ) : (
          <Sparkles size={12} className="shrink-0 text-faint" />
        )}
        <span className="shrink-0 text-muted">{t(isStreaming ? "Thinking…" : "Thought")}</span>
      </button>
      <div className="tc-fold" data-open={showBody ? "true" : "false"}>
        <div className="tc-fold-inner">
          <div className="ml-[5px] mt-1 mb-1 border-l border-border-soft pl-3.5 text-small leading-[1.65] text-muted">
            {loadError ? (
              <p className="text-danger">{t(loadError)}</p>
            ) : (
              <Markdown
                source={combinedBody}
                preset="thinking"
                pages={context?.pages}
                issues={context?.issues}
                artifacts={context?.artifacts}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Keep all thinking + tool calls in a contiguous work block inside ONE calm process trace
// (open while live, folded cleanly into one quiet summary row once settled). Terminal failure
// banners stay outside so errors are never hidden inside a collapsed group.
function StepListContent({ steps, live }: { steps: AgentStepFrame[]; live: boolean }) {
  const t = useT();
  const visible = steps.filter(isVisibleStep);
  if (visible.length === 0) return null;

  const normalSteps: AgentStepFrame[] = [];
  const terminalErrors: AgentStepFrame[] = [];
  for (const step of visible) {
    if (step.status === "error" && step.title === "Agent turn failed") {
      terminalErrors.push(step);
    } else {
      normalSteps.push(step);
    }
  }

  const entries = buildProcessEntries(normalSteps, t);
  const toolSteps = normalSteps.filter((step) => step.kind !== "thinking");
  const hasThinking = normalSteps.some((step) => step.kind === "thinking");

  const renderNormal = () => {
    if (normalSteps.length === 0) return null;
    // Pure thinking block (no tools): collapse into one quiet Thought toggle.
    if (toolSteps.length === 0) {
      return <ThinkingMergedRow key={normalSteps[0]!.key} steps={normalSteps} />;
    }
    // Single isolated settled tool step with no thinking: one quiet line.
    if (!live && toolSteps.length === 1 && !hasThinking && entries.length === 1 && entries[0]!.kind === "tool") {
      const entry = entries[0]!;
      return <StepLine key={entry.key} step={entry.group.step} group={entry.group} />;
    }

    const failed = toolSteps.filter((step) => step.status === "error" || step.status === "denied").length;
    const running = normalSteps.some((step) => step.status === "running");
    const activeStep = [...normalSteps].reverse().find((step) => step.status === "running");
    const activeIsThinking = activeStep?.kind === "thinking";
    const activeLabel = activeStep && !activeIsThinking ? formatAgentStep(activeStep, t) : null;
    const distinctActions: string[] = [];
    for (const entry of entries) {
      if (entry.kind !== "tool") continue;
      if (!distinctActions.includes(entry.group.display.action)) {
        distinctActions.push(entry.group.display.action);
      }
      if (distinctActions.length >= 3) break;
    }
    const actionHint = distinctActions.join(" · ");
    const stepCountText =
      toolSteps.length === 1
        ? t("1 step")
        : t("{count} steps", { count: String(toolSteps.length) });
    const settledSummary = hasThinking
      ? toolSteps.length === 1
        ? t("Thought · 1 step")
        : t("Thought · {count} steps", { count: String(toolSteps.length) })
      : stepCountText;

    return (
      <StepGroup
        key={normalSteps[0]!.key}
        entries={entries}
        live={live}
        summary={(open) => (
          <>
            <ChevronRight
              size={12}
              className={`shrink-0 text-faint transition-transform duration-200 ${open ? "rotate-90" : ""}`}
            />
            {running && <Loader2 size={11} className="shrink-0 animate-spin text-muted" />}
            <span className="shrink-0">
              {running && activeIsThinking ? t("Thinking…") : running ? stepCountText : settledSummary}
            </span>
            {running ? (
              activeIsThinking ? (
                toolSteps.length > 0 && (
                  <span className="min-w-0 truncate text-meta text-faint">· {stepCountText}</span>
                )
              ) : activeLabel ? (
                <span className="min-w-0 truncate text-meta text-faint">
                  · {activeLabel.action}{activeLabel.target ? ` · ${activeLabel.target}` : ""}
                </span>
              ) : null
            ) : actionHint ? (
              <span className="min-w-0 truncate text-meta text-faint">· {actionHint}</span>
            ) : null}
            {failed > 0 && (
              <span className="shrink-0 text-caption text-danger">
                {t("{count} failed", { count: String(failed) })}
              </span>
            )}
          </>
        )}
      />
    );
  };

  return (
    <div className="space-y-1.5">
      {renderNormal()}
      {terminalErrors.map((step) => (
        <StepLine key={step.key} step={step} />
      ))}
    </div>
  );
}

const StepList = memo(StepListContent);
const STEP_GROUP_PREVIEW_LIMIT = 10;
function StepGroup({
  entries,
  live,
  summary,
}: {
  entries: ProcessEntry[];
  live: boolean;
  summary: (open: boolean) => ReactNode;
}) {
  const t = useT();
  const [opened, setOpened] = useState<boolean | null>(null);
  const [showAll, setShowAll] = useState(false);
  const open = opened ?? live;
  const hiddenCount = !showAll && entries.length > STEP_GROUP_PREVIEW_LIMIT ? entries.length - STEP_GROUP_PREVIEW_LIMIT : 0;
  const visible = hiddenCount > 0 ? entries.slice(-STEP_GROUP_PREVIEW_LIMIT) : entries;
  return (
    <div className="min-w-0" data-step-group>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpened(!open)}
        className="flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-1.5 py-0.5 -ml-1.5 text-small tabular-nums text-faint transition-colors hover:bg-surface hover:text-text"
      >
        {summary(open)}
      </button>
      <div className="tc-fold" data-open={open ? "true" : "false"}>
        <div className="tc-fold-inner">
          <div
            data-testid="step-group-list"
            className="ml-[5px] mt-1 mb-0.5 space-y-0.5 border-l border-border-soft pl-3"
          >
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="mb-0.5 rounded px-1 py-0.5 text-caption text-faint transition-colors hover:bg-surface hover:text-text"
              >
                {t("Show {count} more steps", { count: String(hiddenCount) })}
              </button>
            )}
            {visible.map((entry) =>
              entry.kind === "thinking" ? (
                <ThinkingMergedRow key={entry.key} steps={entry.steps} />
              ) : (
                <StepLine key={entry.key} step={entry.group.step} group={entry.group} />
              )
            )}
            {showAll && entries.length > STEP_GROUP_PREVIEW_LIMIT && (
              <button
                type="button"
                onClick={() => setShowAll(false)}
                className="mt-0.5 rounded px-1 py-0.5 text-caption text-faint transition-colors hover:bg-surface hover:text-text"
              >
                {t("Hide earlier steps")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
const StepContext = createContext<{
  workspaceId: string;
  threadId: string;
  pages?: PageContext;
  issues?: IssueContext;
  artifacts?: ArtifactContext;
  onRefreshSkills?: (force?: boolean) => void;
} | null>(null);
function TurnStatus({ inline = false, startedAt }: { inline?: boolean; startedAt?: number }) {
  const t = useT();
  const [seconds, setSeconds] = useState(() =>
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
  );
  useEffect(() => {
    const tick = () => {
      if (startedAt) setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
      else setSeconds((value) => value + 1);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return (
    <span
      className={`inline-flex items-center gap-2 tabular-nums text-faint ${inline ? "mt-2 text-meta" : "text-small"}`}
      data-testid="turn-status"
    >
      <span className="tc-pulse-dot h-1.5 w-1.5 shrink-0 rounded-full bg-muted" aria-hidden />
      <span>{seconds > 0 ? t("Thinking… {seconds}s", { seconds: String(seconds) }) : t("Thinking…")}</span>
    </span>
  );
}

function translateTurnError(error: string, t: (key: string) => string): string {
  const using = error.match(/^(.+) is using this conversation$/);
  if (using) return t("{name} is using this conversation").replace("{name}", using[1]!);
  const hinted = error.split(" — ");
  if (hinted.length > 1) {
    const head = translateTurnError(hinted[0]!, t);
    return `${head} — ${t(hinted.slice(1).join(" — "))}`;
  }
  return t(error);
}

// Harness errors end with their log path. Splitting it off lets the sentence itself be translated.
function TurnError({ error, onDismiss }: { error: string; onDismiss?: () => void }) {
  const t = useT();
  const [message, log] = error.split(" Log: ");
  return (
    <div className="mb-2 flex items-start gap-2 px-1 text-small" data-testid="turn-error">
      <div className="min-w-0 flex-1">
        <p className="text-danger">{translateTurnError(message, t)}</p>
        {log && <p className="mt-0.5 break-all text-caption text-faint">{t("Log: {path}", { path: log })}</p>}
      </div>
      {onDismiss && (
        <button
          type="button"
          aria-label={t("Dismiss")}
          onClick={onDismiss}
          className="grid size-6 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-active hover:text-text"
        >
          <X size={13} aria-hidden />
        </button>
      )}
    </div>
  );
}

function StepIcon({ kind }: { kind: StepIconKind }) {
  switch (kind) {
    case "search": return <Search size={12} className="shrink-0 text-faint" />;
    case "read": return <FileText size={12} className="shrink-0 text-faint" />;
    case "write": return <Pencil size={12} className="shrink-0 text-faint" />;
    case "command": return <Terminal size={12} className="shrink-0 text-faint" />;
    case "info": return <Info size={12} className="shrink-0 text-faint" />;
    default: return <Wrench size={12} className="shrink-0 text-faint" />;
  }
}

function StepLineContent({ step: source, group }: { step: AgentStepFrame; group?: GroupedStepItem }) {
  const context = useContext(StepContext);
  const [loaded, setLoaded] = useState<string | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const step = loaded === undefined ? source : { ...source, detail: loaded ?? undefined };
  const isTerminalError = step.status === "error" && step.title === "Agent turn failed";
  const load = useCallback(() => {
    if (!source.detail && source.detailAvailable && loaded === undefined && context) {
      void loadAgentStepDetailAction(context.workspaceId, context.threadId, source.key)
        .then((result) => {
          if (result.ok) { setLoaded(result.data); setLoadError(null); }
          else setLoadError(result.error);
        })
        .catch(() => setLoadError("Could not load details."));
    }
  }, [source.detail, source.detailAvailable, loaded, context, source.key]);
  // Auto-load persisted terminal failure detail so the failure reason stays visible across reloads.
  useEffect(() => {
    if (isTerminalError && !source.detail && source.detailAvailable && loaded === undefined) {
      load();
    }
  }, [isTerminalError, source.detail, source.detailAvailable, loaded, load]);
  const t = useT();
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  if (step.kind === "thinking") {
    const isStreaming = step.status === "running";
    const open = userExpanded ?? isStreaming;
    const toggle = () => {
      const next = !open;
      setUserExpanded(next);
      if (next) load();
    };
    const showBody = open && Boolean(loadError || step.detail || step.title);
    return (
      <div className="min-w-0" data-testid="thinking-step">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className="flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-1.5 py-0.5 -ml-1.5 text-small leading-[1.4] text-faint transition-colors hover:bg-surface hover:text-text"
        >
          <ChevronRight
            size={12}
            className={`shrink-0 text-faint transition-transform duration-200 ${open ? "rotate-90" : ""}`}
          />
          {isStreaming ? (
            <Loader2 size={11} className="shrink-0 animate-spin text-muted" />
          ) : (
            <Sparkles size={12} className="shrink-0 text-faint" />
          )}
          <span className="shrink-0 text-muted">{t(isStreaming ? "Thinking…" : "Thought")}</span>
        </button>
        <div className="tc-fold" data-open={showBody ? "true" : "false"}>
          <div className="tc-fold-inner">
            <div className="ml-[5px] mt-1 mb-1 border-l border-border-soft pl-3.5 text-small leading-[1.65] text-muted">
              {loadError ? (
                <p className="text-danger">{t(loadError)}</p>
              ) : (
                <Markdown
                  source={step.detail ?? step.title}
                  preset="thinking"
                  pages={context?.pages}
                  issues={context?.issues}
                  artifacts={context?.artifacts}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
  const expanded = userExpanded ?? false;
  if (isTerminalError) {
    const reason = (loadError ?? stepDetail(step)).trim();
    const [message, log] = reason ? reason.split(" Log: ") : ["", undefined];
    if (message === "The turn was cancelled.") {
      return (
        <p className="text-caption text-faint" data-testid="step-turn-stopped">
          {t("Stopped")}
        </p>
      );
    }
    return (
      <div className="rounded-[10px] border border-danger/20 bg-danger/[0.04] px-3 py-2 text-small" data-testid="step-turn-failed">
        <div className="flex items-center gap-1.5 font-medium text-danger">
          <Info size={13} className="shrink-0" aria-hidden />
          <span>{t("Agent turn failed")}</span>
        </div>
        {message && <p className="mt-1 break-words [overflow-wrap:anywhere] leading-relaxed text-danger/90">{translateTurnError(message, t)}</p>}
        {log && <p className="mt-0.5 break-all text-caption text-faint">{t("Log: {path}", { path: log })}</p>}
      </div>
    );
  }
  // Re-format once step detail loads so persisted `tacos.call_tool` rows unwrap cleanly on expand too.
  const display = loaded !== undefined || !group ? formatAgentStep(step, t) : group.display;
  const repeatCount = group?.items.length ?? 1;
  const hasDetail = Boolean(step.detail || step.detailAvailable);
  const detail = expanded ? (loadError ?? stepDetail(step)) : "";
  const failed = step.status === "error" || step.status === "denied";

  // Plan A: if a tool step's target matches a known workspace doc, artifact, task, or URL,
  // render it as a quiet borderless click-to-open reference directly inside the step row!
  const renderStepTarget = () => {
    const rawTarget = display.target?.trim();
    if (!rawTarget) return null;
    const lower = rawTarget.toLowerCase();
    const upper = rawTarget.replace(/^#/, "").toUpperCase();
    const matchedArt = context?.artifacts?.lookup[lower];
    if (matchedArt) {
      return (
        <a
          href={matchedArt.downloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-ref-kind="artifact"
          onClick={(e) => e.stopPropagation()}
          className="tc-ref min-w-0 truncate text-meta leading-[1.5]"
        >
          <span className="tc-ref-ico" aria-hidden><Package size={11.5} /></span>
          <span className="truncate">{matchedArt.name}</span>
        </a>
      );
    }
    const matchedPage = context?.pages?.lookup[lower];
    if (matchedPage && context?.pages?.onOpen) {
      return (
        <button
          type="button"
          data-ref-kind="doc"
          onClick={(e) => { e.stopPropagation(); context.pages?.onOpen?.(matchedPage.id); }}
          className="tc-ref min-w-0 truncate text-meta leading-[1.5]"
        >
          <span className="tc-ref-ico" aria-hidden><FileText size={11.5} /></span>
          <span className="truncate">{matchedPage.title}</span>
        </button>
      );
    }
    const matchedIssue = context?.issues
      ? Object.values(context.issues.lookup).find((it) => it.identifier.toUpperCase() === upper)
      : undefined;
    if (matchedIssue && context?.issues?.onOpen) {
      return (
        <button
          type="button"
          data-ref-kind="task"
          onClick={(e) => { e.stopPropagation(); context.issues?.onOpen?.(matchedIssue.id); }}
          className="tc-ref min-w-0 truncate text-meta leading-[1.5]"
        >
          <span className="font-mono text-[0.875em] font-normal tabular-nums text-faint">{matchedIssue.identifier}</span>
          {matchedIssue.title && <span className="truncate">{matchedIssue.title}</span>}
        </button>
      );
    }
    if (/^https?:\/\//i.test(rawTarget)) {
      return (
        <a
          href={rawTarget}
          target="_blank"
          rel="noopener noreferrer"
          data-ref-kind="web"
          onClick={(e) => e.stopPropagation()}
          className="tc-ref min-w-0 truncate text-meta leading-[1.5]"
        >
          <span className="tc-ref-ico" aria-hidden><Globe size={11.5} /></span>
          <span className="truncate">{rawTarget.replace(/^https?:\/\/(www\.)?/i, "").slice(0, 44)}</span>
          <span className="tc-ref-ext" aria-hidden><ArrowUpRight size={10} /></span>
        </a>
      );
    }
    return (
      <span
        className={`min-w-0 truncate text-meta leading-[1.5] text-faint ${display.monoTarget ? "font-mono" : ""}`}
        title={rawTarget}
      >
        {rawTarget}
      </span>
    );
  };

  const rowContent = (
    <>
      {step.status === "running"
        ? <LoaderCircle size={12} className="shrink-0 animate-spin text-muted" />
        : <StepIcon kind={display.iconKind} />}
      <span className={`shrink-0 text-small leading-[1.4] ${step.status === "running" ? "text-text" : "text-muted"}`}>
        {display.action}
      </span>
      {renderStepTarget()}
      {repeatCount > 1 && (
        <span className="shrink-0 rounded bg-elevated px-1 text-caption tabular-nums text-faint">
          ×{repeatCount}
        </span>
      )}
      {failed && (
        <span className="ml-auto shrink-0 text-caption text-danger">
          {t(step.status === "denied" ? "denied" : "failed")}
        </span>
      )}
    </>
  );
  if (!hasDetail) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5" data-testid="agent-step-line">
        {rowContent}
      </div>
    );
  }
  return (
    <div className="min-w-0" data-testid="agent-step-line">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => {
          const next = !expanded;
          setUserExpanded(next);
          if (next) load();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            const next = !expanded;
            setUserExpanded(next);
            if (next) load();
          }
        }}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-elevated"
      >
        {rowContent}
      </div>
      <div className="tc-fold" data-open={Boolean(expanded && detail) ? "true" : "false"}>
        <div className="tc-fold-inner">
          {detail && (
            <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md border border-border bg-surface p-2 font-mono text-meta leading-relaxed text-muted">
              {detail}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}

const StepLine=memo(StepLineContent);

function isDestructiveOrCrossWorkspace(card: AgentApprovalCard): boolean {
  if (/delete|remove|trash|purge|destroy|drop|revoke|reset|wipe|forget/i.test(card.tool)) return true;
  if (/cross[-_ ]?workspace|workspaceId/i.test(card.params ?? "") && /other|external|cross/i.test(card.message)) return true;
  return false;
}

function ApprovalPanel({
  card,
  queuedCount = 1,
  busy,
  onAnswer,
}: {
  card: AgentApprovalCard;
  queuedCount?: number;
  busy: boolean;
  onAnswer: (requestId: string, decision: "accept" | "decline" | "accept-turn") => void;
}) {
  const t = useT();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), 350);
    return () => clearTimeout(timer);
  }, []);
  const locked = busy || !armed;
  const allowTurn = !isDestructiveOrCrossWorkspace(card);
  return (
    <div className="tacos-popover-enter rounded-xl border border-[#e7c999] bg-[#fffdf9] p-3.5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]" data-approval-request={card.requestId}>
      <div className="flex flex-wrap items-center gap-2 text-small font-semibold text-text">
        <span className="inline-flex items-center gap-1 rounded-[5px] bg-[#fdf1e0] px-1.5 py-0.5 text-caption font-medium text-[#955006]">
          <Shield size={11} aria-hidden />
          {t("Permission needed")}
        </span>
        {queuedCount > 1 && (
          <span className="rounded bg-elevated px-1.5 py-0.5 text-caption tabular-nums text-muted">
            1 / {queuedCount}
          </span>
        )}
        <span className="ml-auto inline-flex h-[18px] items-center whitespace-nowrap rounded-[5px] border border-border bg-bg px-1.5 font-mono text-caption font-normal text-muted">
          {card.tool}
        </span>
      </div>
      <p className="mt-2 break-words [overflow-wrap:anywhere] text-body leading-[1.55] text-text">{translateApprovalMessage(card.message, t)}</p>
      {card.description && <p className="mt-1 break-words [overflow-wrap:anywhere] text-small leading-relaxed text-muted">{t(card.description)}</p>}
      {card.params && (
        <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-border-soft bg-surface px-2.5 py-2 font-mono text-meta leading-[1.55] text-text">
          {card.params}
        </pre>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onAnswer(card.requestId, "accept")}
          disabled={locked}
          className="inline-flex h-[30px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-small font-medium text-white transition-[color,background-color,opacity,scale] duration-120 ease-out hover:bg-accent-hover active:enabled:scale-[0.98] disabled:opacity-50"
        >
          {t("Allow once")}
        </button>
        {allowTurn && (
          <button
            type="button"
            onClick={() => onAnswer(card.requestId, "accept-turn")}
            disabled={locked}
            title={t("Stop asking for the rest of this turn")}
            className="inline-flex h-[30px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-3 text-small font-medium text-text transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out hover:bg-active active:enabled:scale-[0.98] disabled:opacity-50"
          >
            {t("Allow for this turn")}
          </button>
        )}
        <button
          type="button"
          onClick={() => onAnswer(card.requestId, "decline")}
          disabled={locked}
          className="inline-flex h-[30px] items-center justify-center rounded-lg border border-border bg-bg px-3 text-small text-muted transition-[color,background-color,opacity,scale] duration-120 ease-out hover:bg-active hover:text-text active:enabled:scale-[0.98] disabled:opacity-50"
        >
          {t("Deny")}
        </button>
      </div>
    </div>
  );
}

// Composer chips shared by the empty state and an open conversation.
function ProjectChip({
  projects,
  value,
  onChange,
  disabled,
}: {
  projects: ProjectOption[];
  value: string;
  onChange: (projectId: string) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const { setProjectComposerOpen } = useUI();
  const current = projects.find((project) => project.id === value);
  return (
    <Menu
      width={240}
      align="left"
      disabled={disabled}
      className="inline-flex min-w-0 max-w-full"
      triggerClassName="flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-[7px] px-1.5 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:cursor-not-allowed disabled:opacity-50 max-[600px]:h-8"
      trigger={
        <>
          {current ? (
            <ProjectIcon color={current.color} icon={current.icon} size={13} />
          ) : (
            <Folder size={13} className="shrink-0" />
          )}
          <span className={`${current ? "min-w-0 max-w-[clamp(80px,22cqw,180px)] truncate max-[600px]:max-w-none" : "shrink-0 whitespace-nowrap"}`} title={current?.name}>{current?.name ?? t("Project")}</span>
          {!disabled && <ChevronDown size={11} className="shrink-0 text-muted opacity-60" />}
        </>
      }
    >
      {(close) => (
        <>
          {projects.length === 0 && <p className="px-2 py-2 text-small text-faint">{t("No projects yet.")}</p>}
          {projects.map((project) => (
            <MenuItem
              key={project.id}
              active={project.id === value}
              onSelect={() => {
                close();
                onChange(project.id);
              }}
            >
              <ProjectIcon color={project.color} icon={project.icon} size={13} />
              <span className="min-w-0 flex-1 truncate text-left">{project.name}</span>
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem
            active={!value}
            onSelect={() => {
              close();
              onChange("");
            }}
          >
            <span className="min-w-0 flex-1 truncate text-left">{t("Don't work in a project")}</span>
          </MenuItem>
          <MenuItem
            onSelect={() => {
              close();
              // Pick the project that comes back into this draft instead of navigating away.
              setProjectComposerOpen(true, (project) => onChange(project.id));
            }}
          >
            <Plus size={13} /> {t("New project")}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="px-2 pb-1 pt-2 text-caption font-medium text-faint">
      {children}
    </p>
  );
}

// "GPT-6.1-Sol" reads as "GPT-6.1 Sol" in the chip, the way Codex writes it.
const prettyModel = (label: string) => label.replace(/-(?=[A-Za-z])/g, " ");

type ModelsByEngine = Partial<Record<AgentEngineId, CodexModel[]>>;

// Local alias: this file's engine union includes the API agent, and the older check string
// expects the historical name in chooseEngine.
type AgentHarnessId = AgentEngineId;

// A model id only means something to the harness that listed it. A saved id that is not on
// this harness's list (another harness's, or one since removed) gives way to its default.
function modelPrefFor(
  models: CodexModel[],
  fallback: { model: string; effort: string },
  model: string,
  effort: string
): { model: string; effort: string } {
  if (models.length === 0) return model ? { model, effort } : fallback;
  const picked = models.find((entry) => entry.slug === model);
  if (!picked) return fallback;
  const validEffort = picked.efforts.some((level) => level.id === effort) ? effort : picked.defaultEffort;
  return { model, effort: validEffort };
}

// Codex picks reasoning with a dot slider instead of a list; dragging snaps to a level.
// #79: the selected harness's plan usage, when it reports one. Codex fills this from
// its app-server; every other harness says "not reported" rather than guessing.
function resetDay(at: string, locale: string) {
  const when = new Date(at);
  const soon = when.getTime() - Date.now() < 7 * 24 * 3600 * 1000;
  return when.toLocaleDateString(locale, soon ? { weekday: "long" } : { month: "short", day: "numeric" });
}

function formatFallbackModelName(slug: string, engine: string): string {
  const bare = slug.startsWith("endpoint-") && slug.includes("/") ? slug.slice(slug.indexOf("/") + 1) : slug;
  if (!bare) return "";
  if (engine === "codex" && !bare.includes("/")) {
    return prettyModel(bare.replace(/^gpt-/i, "GPT-"));
  }
  return bare;
}

function ComposerSubscription({
  workspaceId,
  engine,
  inline,
  hideWhenUnreported = false,
}: {
  workspaceId: string;
  engine: AgentEngineId;
  inline?: boolean;
  hideWhenUnreported?: boolean;
}) {
  const t = useT();
  const locale = useLocale() === "zh" ? "zh-CN" : "en-US";
  const [info, setInfo] = useState<{ source: string; windows: { id: string; label: string; remainingPercent: number; resetsAt: string | null }[]; hint: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(() => {
    if (engine === "api") return;
    setRefreshing(true);
    setFailed(false);
    void getHarnessSubscriptionAction(workspaceId, engine)
      .then((result) => {
        if (result.ok) setInfo(result.data);
        else setFailed(true);
      })
      .catch(() => setFailed(true))
      .finally(() => setRefreshing(false));
  }, [workspaceId, engine]);
  useEffect(() => {
    if (engine === "api") return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInfo(null);
    setFailed(false);
    void getHarnessSubscriptionAction(workspaceId, engine)
      .then((result) => {
        if (cancelled) return;
        if (result.ok) setInfo(result.data);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, engine]);
  if (engine === "api") return null;
  const windows = info?.windows ?? [];
  const first = windows[0];
  if (hideWhenUnreported && !first) return null;
  const title = windows.length
    ? windows
        .map(
          (window) =>
            `${window.label}: ${t("{percent}% left", { percent: String(Math.round(window.remainingPercent)) })}${
              window.resetsAt ? ` · ${new Date(window.resetsAt).toLocaleString(locale)}` : ""
            }`
        )
        .join("\n")
    : info?.hint
      ? t(info.hint)
      : t("This harness does not report plan usage.");
  const summary = first
    ? first.resetsAt
      ? t("Plan {percent}% left, resets {when}", { percent: String(Math.round(first.remainingPercent)), when: resetDay(first.resetsAt, locale) })
      : t("Plan {percent}% left", { percent: String(Math.round(first.remainingPercent)) })
    : info || failed
      ? t("Plan: not reported")
      : t("Plan…");
  if (hideWhenUnreported) {
    return (
      <div
        data-testid="composer-subscription"
        title={title}
        className="-mx-1.5 mt-1.5 flex items-center justify-between gap-2 border-t border-border-soft px-3.5 pt-1.5 pb-0.5 text-caption tabular-nums text-faint"
      >
        <span className="truncate">{summary}</span>
        <button
          type="button"
          disabled={refreshing}
          onClick={load}
          title={t("Refresh plan usage")}
          aria-label={t("Refresh plan usage")}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-faint transition-colors hover:bg-active hover:text-text disabled:opacity-40"
        >
          <RefreshCw size={11} className={refreshing ? "animate-spin" : ""} aria-hidden />
        </button>
      </div>
    );
  }
  return inline ? (
    <span data-testid="composer-subscription" title={title} className="text-meta tabular-nums text-faint">
      {summary}
    </span>
  ) : (
    <p data-testid="composer-subscription" title={title} className="px-2 py-1 text-small tabular-nums text-faint">
      {summary}
    </p>
  );
}

function useIsPhone() {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 600px)");
    const update = () => setPhone(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return phone;
}

// Single-scroll, deduplicated engine + model + effort picker for this chat.
function ChatHarnessChip({
  workspaceId,
  engines,
  agentEngine,
  value,
  onEngine,
  models,
  defaultModel,
  model,
  effort,
  onModel,
  disabled,
  align = "right",
}: {
  workspaceId: string;
  engines: AgentHarnessOption[];
  agentEngine: string;
  value: AgentEngineId;
  onEngine: (engine: AgentEngineId) => void;
  models: CodexModel[];
  defaultModel: string;
  model: string;
  effort: string;
  onModel: (model: string, effort: string) => void;
  disabled?: boolean;
  serverMode?: boolean;
  align?: "left" | "right";
}) {
  const t = useT();
  const isPhone = useIsPhone();
  const [sheetOpen, setSheetOpen] = useState(false);
  const settingsHref = useMyAgentSettingsHref();
  const { scope } = useUI();
  const choices = useAgentModelChoices(workspaceId, scope, value, !disabled);
  const list = choices.models ?? models;
  const picked = list.find((entry) => entry.slug === model);
  const modelName = (entry: CodexModel) =>
    !entry.slug ? t(entry.label) : value === "codex" && !entry.slug.includes("/") ? prettyModel(entry.label) : entry.label;
  const efforts = picked?.efforts.map((level) => ({ ...level, label: nativeEffortLabel(level) })) ?? [];
  const effortLabel = efforts.find((level) => level.id === effort)?.label ?? (effort ? nativeEffortLabel(effort) : undefined);
  const harness = engines.find((entry) => entry.id === value);
  const shortEngineLabel = (entry: { id: AgentEngineId; label?: string }) => {
    const raw = t(entry.label ?? HARNESS_LABEL[entry.id] ?? entry.id);
    return raw === "DeepSeek Harness" ? "DeepSeek" : raw;
  };
  const harnessText = harness ? shortEngineLabel(harness) : t(HARNESS_LABEL[value] ?? value);
  const displayModel = picked ? modelName(picked) : model ? formatFallbackModelName(model, value) : null;
  const label = [harnessText, displayModel, effort && effortLabel ? effortLabel : null].filter(Boolean).join(" · ");
  const readyEngines = engines.filter((entry) => entry.available);
  const unreadyEngines = engines.filter((entry) => !entry.available);
  const normLabel = (text: string) => text.trim().toLowerCase().replace(/[-_\s]+/g, " ");
  // Defensively deduplicate subscription models that share the same display name (e.g. rolling aliases).
  const subscriptionByName = new Map<string, CodexModel>();
  for (const entry of list) {
    if (entry.slug.startsWith("endpoint-")) continue;
    const key = normLabel(modelName(entry));
    const existing = subscriptionByName.get(key);
    if (!existing) {
      subscriptionByName.set(key, entry);
      continue;
    }
    const score = (item: CodexModel) =>
      (item.slug === model ? 4 : 0) +
      (item.slug === defaultModel ? 2 : 0) +
      (normLabel(item.slug) === key ? 1 : 0);
    if (score(entry) > score(existing)) subscriptionByName.set(key, entry);
  }
  const subscriptionModels = [...subscriptionByName.values()];
  const customApiModels = list.filter((entry) => entry.slug.startsWith("endpoint-"));
  const showModelGroups = subscriptionModels.length > 0 && customApiModels.length > 0;
  const visibleModelCount = showModelGroups ? subscriptionModels.length + customApiModels.length : list.length;

  const renderModelRow = (entry: CodexModel, showEndpointSource: boolean, close: () => void) => (
    <MenuItem
      key={entry.slug}
      active={entry.slug === model}
      onSelect={() => {
        const nextEffort = entry.efforts.some((level) => level.id === effort) ? effort : entry.defaultEffort;
        onModel(entry.slug, nextEffort);
        if (entry.efforts.length <= 1) close();
      }}
    >
      <span translate="no" className="min-w-0 flex-1 truncate text-left">{modelName(entry)}</span>
      {showEndpointSource && entry.description ? (
        <span className="max-w-[96px] shrink-0 truncate text-caption text-faint">{entry.description}</span>
      ) : entry.slug === defaultModel && entry.slug ? (
        <span className="shrink-0 text-caption text-faint">{t("Default")}</span>
      ) : null}
    </MenuItem>
  );

  const renderSheetModelRow = (entry: CodexModel, showEndpointSource: boolean) => {
    const active = entry.slug === model;
    return (
      <button
        key={entry.slug}
        type="button"
        onClick={() => {
          const nextEffort = entry.efforts.some((level) => level.id === effort) ? effort : entry.defaultEffort;
          onModel(entry.slug, nextEffort);
          if (entry.efforts.length <= 1) setSheetOpen(false);
        }}
        className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-body transition-colors ${
          active ? "bg-elevated font-medium text-text" : "text-text active:bg-surface"
        }`}
      >
        <span translate="no" className="min-w-0 flex-1 truncate">{modelName(entry)}</span>
        {showEndpointSource && entry.description ? (
          <span className="max-w-[110px] shrink-0 truncate text-caption text-faint">{entry.description}</span>
        ) : entry.slug === defaultModel && entry.slug ? (
          <span className="shrink-0 text-caption text-faint">{t("Default")}</span>
        ) : null}
        {active && <Check size={15} className="shrink-0 text-text" aria-hidden />}
      </button>
    );
  };

  if (isPhone) {
    return (
      <>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            choices.refresh();
            setSheetOpen(true);
          }}
          className="flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-[color,background-color,scale] duration-120 ease-out hover:bg-elevated hover:text-text active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span data-testid="composer-harness" className="flex min-w-0 items-center gap-1.5">
            <HarnessGlyph engine={value} size={12} />
            <span translate="no" className="max-w-[clamp(130px,56cqw,300px)] truncate">{label}</span>
            <ChevronDown size={11} className="shrink-0 opacity-60" aria-hidden />
          </span>
        </button>

        <Dialog.Root open={sheetOpen} onOpenChange={setSheetOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[75] bg-[rgba(13,13,13,0.34)]" />
            <Dialog.Content
              aria-describedby={undefined}
              data-testid="composer-harness-menu"
              className="fixed inset-x-0 bottom-0 z-[80] flex max-h-[82dvh] flex-col rounded-t-2xl bg-bg pb-[env(safe-area-inset-bottom)] shadow-[0_-10px_30px_rgba(0,0,0,0.14)] focus:outline-none"
            >
              <div className="mx-auto mt-2 mb-1 h-1 w-9 shrink-0 rounded-full bg-border-strong" aria-hidden />
              <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-1">
                <Dialog.Title className="m-0 text-lead font-semibold text-text">
                  {t("Engine for this chat")}
                </Dialog.Title>
                <button
                  type="button"
                  onClick={() => setSheetOpen(false)}
                  aria-label={t("Close")}
                  className="grid size-8 place-items-center rounded-lg text-muted active:bg-elevated"
                >
                  <X size={16} aria-hidden />
                </button>
              </div>

              {/* Engine pills */}
              <div className="shrink-0 border-b border-border-soft px-4 pb-3">
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {readyEngines.map((entry) => {
                    const selected = entry.id === value;
                    const isDefault = entry.id === agentEngine;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onEngine(entry.id)}
                        className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-small transition-colors ${
                          selected
                            ? "border-border-strong bg-elevated font-medium text-text"
                            : "border-border bg-bg text-muted"
                        }`}
                      >
                        <HarnessGlyph engine={entry.id} size={13} />
                        <span translate="no">{shortEngineLabel(entry)}</span>
                        {isDefault && (
                          <span className="rounded bg-bg/80 px-1 py-px text-caption font-normal text-faint">
                            {t("Default")}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Model list */}
              <div className="flex shrink-0 items-center justify-between px-4 pb-1 pt-2.5">
                <span className="text-caption font-medium text-faint">{t("Model")}</span>
                {visibleModelCount > 0 && (
                  <span className="text-caption tabular-nums text-faint">
                    {t("{count} available", { count: visibleModelCount })}
                  </span>
                )}
              </div>
              <div data-testid="composer-harness-models" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-2">
                {choices.loading && !list.length && <p role="status" className="px-2 py-2 text-small text-faint">{t("Loading…")}</p>}
                {choices.stale && <p className="px-2 py-1.5 text-small text-muted">{t("Could not refresh models. Your selection has not changed.")}</p>}
                {showModelGroups ? (
                  <>
                    <p className="px-3 pb-1 pt-1.5 text-caption text-faint">{t("Subscription models")}</p>
                    {subscriptionModels.map((entry) => renderSheetModelRow(entry, false))}
                    <p className="px-3 pb-1 pt-2.5 text-caption text-faint">{t("Custom API")}</p>
                    {customApiModels.map((entry) => renderSheetModelRow(entry, true))}
                  </>
                ) : (
                  list.map((entry) => renderSheetModelRow(entry, entry.slug.startsWith("endpoint-")))
                )}
              </div>

              {/* Reasoning effort + subscription */}
              <div className="shrink-0 border-t border-border-soft px-4 pt-2.5 pb-2">
                {efforts.length > 1 && (
                  <div className="mb-2">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-caption font-medium text-faint">{t("Reasoning effort")}</span>
                      <span className="font-mono text-caption text-faint">{effortLabel || "Default"}</span>
                    </div>
                    <div role="radiogroup" aria-label={t("Reasoning effort")} className="flex flex-wrap gap-1.5 rounded-xl bg-surface p-1">
                      {efforts.map((level) => (
                        <button
                          key={level.id}
                          type="button"
                          role="radio"
                          aria-checked={level.id === effort}
                          onClick={() => onModel(model, level.id)}
                          className={`min-h-8 min-w-[44px] flex-1 rounded-lg px-2.5 text-small transition-colors ${
                            level.id === effort
                              ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.08)] ring-1 ring-black/[0.06]"
                              : "text-muted"
                          }`}
                        >
                          {level.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <ComposerSubscription workspaceId={workspaceId} engine={value} hideWhenUnreported />
                <div className="mt-1.5 flex items-center justify-between gap-2 pt-1 text-caption">
                  <Link
                    href={settingsHref(workspaceId, "general")}
                    scroll={false}
                    onClick={() => setSheetOpen(false)}
                    className="truncate text-muted"
                  >
                    {unreadyEngines.length > 0 ? t("Configure more engines…") : t("Change the default in My agent settings")}
                  </Link>
                  <span className="shrink-0 text-faint">{t("This chat only")}</span>
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </>
    );
  }

  return (
    <Menu
      width={448}
      maxHeight={468}
      scrollContent={false}
      padded={false}
      align={align}
      disabled={disabled}
      className="min-w-0"
      onOpenChange={(open) => { if (open) choices.refresh(); }}
      triggerClassName="flex h-7 max-w-full items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-[color,background-color,scale] duration-120 ease-out hover:bg-elevated hover:text-text active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
      trigger={
        <span data-testid="composer-harness" className="flex min-w-0 items-center gap-1.5">
          <HarnessGlyph engine={value} size={12} />
          <span translate="no" className="max-w-[clamp(130px,56cqw,300px)] truncate">{label}</span>
          <ChevronDown size={11} className="shrink-0 opacity-60" aria-hidden />
        </span>
      }
    >
      {(close) => (
        <div data-testid="composer-harness-menu" className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            {/* Left rail: vertical engine list */}
            <div className="flex w-[136px] shrink-0 flex-col border-r border-border-soft bg-[#fafafa] p-1.5 sm:w-[144px]">
              <SectionLabel>{t("Engine for this chat")}</SectionLabel>
              <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain">
                {readyEngines.map((entry) => {
                  const selected = entry.id === value;
                  const isDefault = entry.id === agentEngine;
                  const fullLabel = t(entry.label);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-pressed={selected}
                      title={fullLabel}
                      onClick={() => onEngine(entry.id)}
                      className={`flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left text-small transition-colors ${
                        selected
                          ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(13,13,13,0.06)] ring-1 ring-black/[0.06]"
                          : "text-muted hover:bg-elevated/70 hover:text-text"
                      }`}
                    >
                      <HarnessGlyph engine={entry.id} size={13} />
                      <span translate="no" className="min-w-0 flex-1 truncate">{shortEngineLabel(entry)}</span>
                      {isDefault && (
                        <span className="shrink-0 rounded bg-elevated px-1 py-px text-caption font-normal text-faint">
                          {t("Default")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right pane: single-scroll model list + native reasoning effort + subscription */}
            <div className="flex min-w-0 flex-1 flex-col p-1.5">
              <div className="flex shrink-0 items-center justify-between px-2 pb-1 pt-1">
                <span className="text-caption font-medium text-faint">{t("Model")}</span>
                {visibleModelCount > 0 && (
                  <span className="text-caption tabular-nums text-faint">
                    {t("{count} available", { count: visibleModelCount })}
                  </span>
                )}
              </div>

              <div data-testid="composer-harness-models" className="tacos-fade-bottom min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
                {choices.loading && !list.length && <p role="status" className="px-2 py-1 text-small text-faint">{t("Loading…")}</p>}
                {choices.stale && <p className="px-2 py-1 text-small text-muted">{t("Could not refresh models. Your selection has not changed.")}</p>}
                {showModelGroups ? (
                  <>
                    <p className="px-2 pb-0.5 pt-1 text-caption text-faint">{t("Subscription models")}</p>
                    {subscriptionModels.map((entry) => renderModelRow(entry, false, close))}
                    <p className="px-2 pb-0.5 pt-2 text-caption text-faint">{t("Custom API")}</p>
                    {customApiModels.map((entry) => renderModelRow(entry, true, close))}
                  </>
                ) : (
                  list.map((entry) => renderModelRow(entry, entry.slug.startsWith("endpoint-"), close))
                )}
              </div>

              <div className="shrink-0">
                {efforts.length > 1 && (
                  <>
                    <div className="-mx-1.5 my-1.5 h-px bg-border-soft" />
                    <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
                      <span className="text-caption font-medium text-faint">{t("Reasoning effort")}</span>
                      <span className="font-mono text-caption text-faint">{effortLabel || "Default"}</span>
                    </div>
                    {efforts.length <= 4 ? (
                      <div role="radiogroup" aria-label={t("Reasoning effort")} className="mx-1 mb-1 flex rounded-[7px] bg-elevated p-0.5">
                        {efforts.map((level) => (
                          <button
                            key={level.id}
                            type="button"
                            role="radio"
                            aria-checked={level.id === effort}
                            onClick={() => onModel(model, level.id)}
                            className={`min-w-0 flex-1 rounded-[6px] px-2 py-1 text-meta transition-colors ${level.id === effort ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-muted hover:text-text"}`}
                          >
                            {level.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div role="radiogroup" aria-label={t("Reasoning effort")} className="mx-1 mb-1 flex flex-wrap gap-1 rounded-[8px] bg-[#f5f5f5] p-1">
                        {efforts.map((level) => (
                          <button
                            key={level.id}
                            type="button"
                            role="radio"
                            aria-checked={level.id === effort}
                            onClick={() => onModel(model, level.id)}
                            className={`inline-flex h-6 items-center rounded-[6px] px-2 text-meta transition-colors ${level.id === effort ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.08)] ring-1 ring-black/[0.06]" : "text-muted hover:bg-bg/70 hover:text-text"}`}
                          >
                            {level.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}

                <ComposerSubscription workspaceId={workspaceId} engine={value} hideWhenUnreported />
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-soft bg-[#fcfcfc] px-2.5 py-1.5">
            <Link href={settingsHref(workspaceId, "general")} scroll={false} onClick={close} className="truncate text-meta text-muted transition-colors hover:text-text">
              {unreadyEngines.length > 0 ? t("Configure more engines…") : t("Change the default in My agent settings")}
            </Link>
            <span className="shrink-0 text-caption text-faint">{t("This chat only")}</span>
          </div>
        </div>
      )}
    </Menu>
  );
}

const clock = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};

// design-final p04/02: how the task's latest run stands, next to the task chip.
function RunState({ run }: { run: NonNullable<MyAgentThreadView["run"]> }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (run.status !== "running") return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [run.status]);
  const minutes = Math.max(1, Math.round((now - new Date(run.startedAt).getTime()) / 60_000));
  const body =
    run.status === "running" ? <><LoaderCircle size={13} className="animate-spin text-[#f2c94c]" aria-hidden />{t("Running")} · <span suppressHydrationWarning className="whitespace-nowrap">{t("{count} min", { count: String(minutes) })}</span></>
    : run.status === "queued" ? <>{t("Queued")}</>
    : run.status === "failed" ? <span className="text-[#d93025]">{t("Failed")}</span>
    : run.status === "cancelled" ? <>{t("Stopped")}</>
    : run.review === "pending" ? <span className="text-[#f2994a]">{t("Waiting for your review")}</span>
    : <>{t("Done")}</>;
  return <span data-testid="run-state" className="ml-1.5 flex shrink-0 items-center gap-1 text-small tabular-nums text-muted">{body}</span>;
}

// design-final p04/03: a proactive check's suggestions. Nothing runs until the person says so.
function SuggestionCards({ workspaceId, suggestions }: { workspaceId: string; suggestions: MyAgentThreadView["suggestions"] }) {
  const t = useT();
  const router = useRouter();
  const { toast } = useUI();
  const [busy, setBusy] = useState<string | null>(null);
  const shown = suggestions.filter((one) => one.status !== "dismissed");
  if (!shown.length) return null;
  const act = async (id: string, action: typeof dismissSuggestionAction) => {
    setBusy(id);
    const result = await action(workspaceId, id);
    setBusy(null);
    if (!result.ok) toast(t(result.error));
    else router.refresh();
  };
  return (
    <div>
      <div data-testid="suggestion-cards" className="overflow-hidden rounded-[10px] border border-border">
        {shown.map((one) => (
          <div key={one.id} data-testid="suggestion-card" className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
            <div className="min-w-0 flex-1">
              <p className="truncate text-body text-text">
                {one.identifier && <span className="mr-1.5 text-small text-muted">{one.identifier}</span>}
                {one.title}
              </p>
              {one.detail && <p className="mt-0.5 truncate text-small text-muted">{one.detail}</p>}
            </div>
            {one.status === "started" ? (
              <span className="shrink-0 text-small text-muted">{t("Started")}</span>
            ) : (
              <>
                <button type="button" disabled={busy !== null} onClick={() => void act(one.id, dismissSuggestionAction)} className="h-[30px] shrink-0 rounded-lg border border-border px-3 text-small text-muted hover:bg-active hover:text-text disabled:opacity-50">
                  {t("Dismiss")}
                </button>
                <button type="button" data-testid="let-it-do-it" disabled={busy !== null} onClick={() => void act(one.id, letItDoItAction)} className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 text-small font-medium text-white hover:bg-accent-hover disabled:opacity-50">
                  <Check size={13} aria-hidden />
                  {t("Let it do it")}
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      <p className="mt-4 text-small text-muted">{t("The same suggestions are in your Inbox.")}</p>
    </div>
  );
}

// design-final p04/04: what My agent remembered in this turn, with Undo. The step carries the
// tool's arguments and its result ("Remembered (fact, id …)").
function RememberCard({ step }: { step: AgentStepFrame }) {
  const t = useT();
  const context = useContext(StepContext);
  const { toast } = useUI();
  const [detail, setDetail] = useState<string | null>(step.detail ?? null);
  const [undone, setUndone] = useState(false);
  const settingsHref = useMyAgentSettingsHref();
  useEffect(() => {
    if (detail || !step.detailAvailable || !context) return;
    let cancelled = false;
    void loadAgentStepDetailAction(context.workspaceId, context.threadId, step.key).then((result) => {
      if (!cancelled && result.ok) setDetail(result.data);
    });
    return () => { cancelled = true; };
  }, [detail, step.detailAvailable, step.key, context]);
  let body = "", id = "";
  try {
    const parsed = JSON.parse(detail ?? "{}") as { arguments?: { body?: string }; result?: unknown };
    body = String(parsed.arguments?.body ?? "");
    id = /id ([0-9a-f-]{8,})/i.exec(JSON.stringify(parsed.result ?? ""))?.[1] ?? "";
  } catch { /* not a TaCos remember call */ }
  if (!body || !context) return null;
  return (
    <div data-testid="remember-card" className="mt-4 flex items-center gap-2 rounded-[10px] border border-border px-3.5 py-2.5 text-small">
      <Brain size={13} className="shrink-0 text-muted" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-muted">
        {t(undone ? "Forgotten:" : "Remembered:")} <span className={`font-medium text-text ${undone ? "line-through" : ""}`}>{body}</span>
      </span>
      {id && !undone && (
        <button type="button" onClick={() => void forgetMemoryAction(context.workspaceId, id).then((result) => { if (result.ok) setUndone(true); else toast(t(result.error)); })}
          className="flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-2 text-muted hover:bg-elevated hover:text-text">
          <Undo2 size={13} aria-hidden /> {t("Undo")}
        </button>
      )}
      <Link href={settingsHref(context.workspaceId, "memory")} scroll={false} className="flex h-7 shrink-0 items-center rounded-[7px] px-2 text-muted hover:bg-elevated hover:text-text">{t("See memory")}</Link>
    </div>
  );
}

type SkillToolResult = {
  ok: true;
  kind: "skill_saved" | "skill_installed";
  slug: string;
  name: string;
  description: string;
  target: "local" | "team" | "both";
  localPath: string | null;
  teamSkillId: string | null;
  pinned: boolean;
};

function asSkillToolResult(value: unknown, depth = 0): SkillToolResult | null {
  if (depth > 8 || value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      return asSkillToolResult(JSON.parse(trimmed), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = asSkillToolResult(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (
    obj.ok === true &&
    (obj.kind === "skill_saved" || obj.kind === "skill_installed") &&
    typeof obj.slug === "string" &&
    obj.slug.trim() &&
    typeof obj.name === "string" &&
    obj.name.trim()
  ) {
    const rawTarget = obj.target;
    const teamSkillId = typeof obj.teamSkillId === "string" && obj.teamSkillId.trim() ? obj.teamSkillId.trim() : null;
    const localPath = typeof obj.localPath === "string" && obj.localPath.trim() ? obj.localPath.trim() : null;
    const target: "local" | "team" | "both" =
      rawTarget === "local" || rawTarget === "team" || rawTarget === "both"
        ? rawTarget
        : teamSkillId && localPath
          ? "both"
          : teamSkillId
            ? "team"
            : "local";
    return {
      ok: true,
      kind: obj.kind,
      slug: obj.slug.trim(),
      name: obj.name.trim(),
      description: typeof obj.description === "string" ? obj.description.trim() : "",
      target,
      localPath,
      teamSkillId,
      pinned: obj.pinned === true,
    };
  }
  for (const key of ["result", "output", "text", "content", "data"]) {
    if (key in obj && obj[key] != null) {
      const hit = asSkillToolResult(obj[key], depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function isSkillResultStep(step: AgentStepFrame): boolean {
  if (step.status !== "done" || step.kind !== "tool") return false;
  if (/(^|[._])(save_skill|install_skill)$/.test(step.title)) return true;
  if (step.target === "save_skill" || step.target === "install_skill") return true;
  if (step.detail && asSkillToolResult(step.detail)) return true;
  return false;
}

function SkillResultCard({ step }: { step: AgentStepFrame }) {
  const t = useT();
  const context = useContext(StepContext);
  const { toast } = useUI();
  const [loadedDetail, setLoadedDetail] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [sharedSkillId, setSharedSkillId] = useState<string | null>(null);
  const rawDetail = step.detail ?? loadedDetail;

  useEffect(() => {
    if (rawDetail || !step.detailAvailable || !context) return;
    let cancelled = false;
    void loadAgentStepDetailAction(context.workspaceId, context.threadId, step.key).then((res) => {
      if (!cancelled && res.ok) setLoadedDetail(res.data);
    });
    return () => { cancelled = true; };
  }, [rawDetail, step.detailAvailable, step.key, context]);

  const result = useMemo(() => asSkillToolResult(rawDetail), [rawDetail]);
  if (!result || !context) return null;

  const effectiveTeamSkillId = sharedSkillId ?? result.teamSkillId;
  const scopeLabel =
    effectiveTeamSkillId && (result.localPath || result.target === "both" || result.target === "local")
      ? t("Local & Team")
      : effectiveTeamSkillId || result.target === "team"
        ? t("Team")
        : t("Local");
  const manageHref = effectiveTeamSkillId
    ? `/${context.workspaceId}/team/skills/${effectiveTeamSkillId}`
    : `/${context.workspaceId}/settings#skills`;

  return (
    <div
      data-testid="skill-result-card"
      className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[10px] border border-border bg-bg px-3 py-2.5"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <BookOpen size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-medium text-small text-text">{result.name}</span>
            <span className="shrink-0 rounded-full border border-border bg-surface px-1.5 py-px text-caption text-muted">
              {scopeLabel}
            </span>
            <span className="shrink-0 font-mono text-caption text-faint">@{result.slug}</span>
          </div>
          {result.description && (
            <p className="mt-0.5 truncate text-meta text-muted" title={result.description}>
              {result.description}
            </p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {!effectiveTeamSkillId ? (
          <button
            type="button"
            disabled={sharing}
            onClick={async () => {
              if (sharing) return;
              setSharing(true);
              const res = await shareMachineSkillAction(context.workspaceId, result.slug);
              setSharing(false);
              if (!res.ok) {
                toast(t(res.error));
                return;
              }
              setSharedSkillId(res.data.id);
              toast(t("Shared to team"));
              context.onRefreshSkills?.(false);
            }}
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-bg px-2 text-meta text-text transition-colors hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Share2 size={12} aria-hidden />
            {t("Share to team")}
          </button>
        ) : sharedSkillId ? (
          <span className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-surface px-2 text-meta text-muted">
            <Check size={12} aria-hidden />
            {t("Shared")}
          </span>
        ) : null}
        <Link
          href={manageHref}
          className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-border bg-bg px-2 text-meta text-text transition-colors hover:bg-elevated"
        >
          {t("Manage")}
        </Link>
      </div>
    </div>
  );
}

// design-final p04/05: a temporary chat is still with My agent, without its memory or sidebar history.
function TemporaryToggle({ value, onChange, disabled }: { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="composer-temporary"
      aria-pressed={value}
      disabled={disabled}
      onClick={() => onChange(!value)}
      title={t("Temporary chats use no memory and keep none, and are hidden from sidebar history and search")}
      className={`flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-small transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        value
          ? "border border-dashed border-border-strong bg-elevated font-medium text-text hover:bg-active"
          : "text-muted hover:bg-elevated hover:text-text"
      }`}
    >
      <EyeOff size={13} aria-hidden /> {t("Temporary")}
    </button>
  );
}

// Skills are mentioned by their short name: "documents" stands for "documents:documents"
// (marketplace skills carry the plugin prefix; the turn resolver accepts either).
function skillToken(skill: AgentSkill): string {
  return skill.name.split(":").pop() || skill.name;
}

function matchSkills(skills: AgentSkill[], query: string) {
  const needle = query.trim().toLowerCase();
  const seen = new Set<string>();
  const named: { skill: AgentSkill; token: string }[] = [];
  const described: { skill: AgentSkill; token: string }[] = [];
  for (const skill of skills) {
    const token = skillToken(skill);
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    if (!needle || key.includes(needle)) {
      named.push({ skill, token });
      seen.add(key);
    } else if (skill.description.toLowerCase().includes(needle)) {
      described.push({ skill, token });
      seen.add(key);
    }
  }
  return [...named, ...described];
}

// The two skill mutations the composer's dialog can run; both are server actions that
// report failures instead of throwing.
function UserMessageBody({ content, bubbleClass }: { content: string; bubbleClass: string }) {
  const { text, files } = splitAttachments(content);
  return (
    <>
      {text && <div className={bubbleClass}>{text}</div>}
      {files.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5" data-testid="message-files">
          {files.map((file) =>
            file.image ? (
              <a key={file.id} href={`/api/files/${file.id}`} target="_blank" rel="noreferrer" title={file.name}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/files/${file.id}`} alt={file.name} className="max-h-40 rounded-lg border border-border object-contain" />
              </a>
            ) : (
              <a
                key={file.id}
                href={`/api/files/${file.id}`}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small max-w-[220px] border border-border bg-elevated bg-bg text-text hover:bg-active"
              >
                <FileText size={14} className="shrink-0 text-faint" />
                <span className="truncate">{file.name}</span>
              </a>
            )
          )}
        </div>
      )}
    </>
  );
}

const SHARED_TURN_POLL_MS = 4000;

type ComposerAttachment = { key: string; name: string; image: boolean; previewUrl?: string; id?: string };

type ContextPart = {
  id: string;
  label: string;
  detail: string;
  tokens: number;
  color: string;
  muted?: boolean;
};

type ContextBreakdown = {
  totalTokens: number;
  windowTokens: number;
  measured: boolean;
  cachedTokens: number;
  /** Cumulative input tokens billed across all tool-call rounds of the latest turn (when multi-step). */
  billedTurnTokens: number;
  engineLabel: string;
  parts: ContextPart[];
};

function formatCompactTokens(tokens: number): string {
  if (tokens <= 0) return "0";
  if (tokens >= 100_000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 10_000) return `${(tokens / 1000).toFixed(0)}k`;
  if (tokens >= 1_000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

/** Build a transparent breakdown of what composes the current conversation's injected context. */
function buildContextBreakdown(input: {
  t: ReturnType<typeof useT>;
  engine: string;
  model: string;
  knownWindow?: number;
  messages: UiMessage[];
  liveMessage: UiMessage | null;
  totalMessageCount: number;
  contextChars: number;
  contextSummaryTokens: number;
  instructionsTokens: number;
  projectCount: number;
  activeProject: ProjectOption | null;
  activeProjectBriefTokens: number;
  focusTaskIdentifier: string | null;
  temporary: boolean;
  memories: InspectorMemoryItem[];
  latestUsage?: LatestThreadUsage | null;
}): ContextBreakdown {
  const { t } = input;
  const allMsgs = input.liveMessage ? [...input.messages, input.liveMessage] : input.messages;
  const allSteps = allMsgs.flatMap((m) => m.steps);
  const toolSteps = allSteps.filter((s) => s.kind !== "thinking");
  const discoverCalls = toolSteps.filter((s) => /(^|\.)discover_tools$/.test(s.title)).length;

  // 1. System prompt + standing instructions
  const systemTokens = BASE_SYSTEM_PROMPT_TOKENS + Math.max(0, input.instructionsTokens);
  const systemDetail = input.instructionsTokens > 0 ? t("Includes standing instructions") : t("Core rules");

  // 2. MCP tool schemas exposed to the model
  const coreToolCount = input.activeProject ? 15 : 12;
  const toolDefTokens = coreToolCount * 185;
  const toolDefDetail =
    discoverCalls > 0
      ? t("{count} core · +{extra} expanded", { count: String(coreToolCount), extra: String(discoverCalls) })
      : t("{count} core tools", { count: String(coreToolCount) });

  // 3. Workspace & project snapshot
  const workspaceBase = 120 + input.projectCount * 28;
  const projectSlice = input.activeProject ? (input.activeProjectBriefTokens > 0 ? input.activeProjectBriefTokens : 320) : 220;
  const focusSlice = input.focusTaskIdentifier ? 320 : 0;
  const workspaceTokens = Math.min(3_200, workspaceBase + projectSlice + focusSlice);
  const workspaceDetail = input.focusTaskIdentifier
    ? t("Task {id} & workspace", { id: input.focusTaskIdentifier })
    : input.activeProject
      ? t("{project} brief", { project: input.activeProject.name })
      : t("{count} projects overview", { count: String(input.projectCount) });

  // 4. Personal memory (preferences + open commitments + relevant facts; disabled in temporary chat)
  let memoryTokens = 0;
  let memoryDetail = t("None saved");
  if (input.temporary) {
    memoryTokens = 0;
    memoryDetail = t("Disabled in temporary chat");
  } else {
    const activeMem = [
      ...input.memories.filter((m) => m.kind === "preference"),
      ...input.memories.filter((m) => m.kind === "commitment" && m.status === "open"),
      ...input.memories.filter((m) => m.kind === "fact").slice(0, 5),
    ];
    if (activeMem.length > 0) {
      memoryTokens = Math.min(
        2_600,
        activeMem.reduce((sum, item) => sum + estimateTextTokens(item.body) + 8, 24)
      );
      memoryDetail = t("{count} active memories", { count: String(activeMem.length) });
    }
  }

  // 5. Messages & attachments
  let loadedChars = 0;
  let messageTokens = 0;
  let imageCount = 0;
  let fileCount = 0;
  for (const msg of allMsgs) {
    loadedChars += msg.content.length;
    const { text, files } = splitAttachments(msg.content);
    messageTokens += estimateTextTokens(text);
    for (const file of files) {
      if (file.image) imageCount += 1;
      else fileCount += 1;
    }
  }
  // Account for older unloaded messages if the thread exceeds the loaded page window.
  const unloadedChars = Math.max(0, input.contextChars - loadedChars);
  if (unloadedChars > 0) {
    messageTokens += Math.round(unloadedChars * 0.5);
  }
  const messageCount = Math.max(input.totalMessageCount, input.messages.length);
  const attachmentCount = imageCount + fileCount;
  const attachmentTokens = imageCount * 800 + fileCount * 600;

  // 6. Tool calls & step outputs
  let stepTokens = 0;
  for (const step of toolSteps) {
    if (step.detail) {
      stepTokens += Math.min(1_800, estimateTextTokens(step.detail) + 40);
    } else {
      stepTokens += 260;
    }
  }

  const parts: ContextPart[] = [
    { id: "system", label: t("System instructions"), detail: systemDetail, tokens: systemTokens, color: "#64748b" },
    { id: "tools", label: t("Tool definitions"), detail: toolDefDetail, tokens: toolDefTokens, color: "#6366f1" },
    { id: "workspace", label: t("Workspace & project"), detail: workspaceDetail, tokens: workspaceTokens, color: "#245bdb" },
    {
      id: "memory",
      label: t("Personal memory"),
      detail: memoryDetail,
      tokens: memoryTokens,
      color: "#16a34a",
      muted: input.temporary || memoryTokens === 0,
    },
  ];
  if (input.contextSummaryTokens > 0) {
    parts.push({
      id: "summary",
      label: t("Compacted summary"),
      detail: t("Earlier turns"),
      tokens: input.contextSummaryTokens,
      color: "#0891b2",
    });
  }
  parts.push({
    id: "messages",
    label: t("Conversation messages"),
    detail: t("{count} messages", { count: String(messageCount) }),
    tokens: messageTokens,
    color: "#d97706",
  });
  if (attachmentCount > 0) {
    parts.push({
      id: "attachments",
      label: t("Attachments"),
      detail: t("{count} files", { count: String(attachmentCount) }),
      tokens: attachmentTokens,
      color: "#db2777",
    });
  }
  if (toolSteps.length > 0) {
    parts.push({
      id: "steps",
      label: t("Tool calls & results"),
      detail: t("{count} steps", { count: String(toolSteps.length) }),
      tokens: stepTokens,
      color: "#7c3aed",
    });
  }

  const estimatedTotal = parts.reduce((sum, item) => sum + item.tokens, 0);
  const windowTokens = inferContextWindow(input.engine, input.model, input.knownWindow);
  const usage =
    input.latestUsage && input.latestUsage.engine === input.engine ? input.latestUsage : null;
  // Separate real single-request context window occupancy (`contextTokens`) from cumulative
  // multi-step billed input (`inputTokens`). Legacy rows (contextTokens === 0) with >1 step
  // or inputTokens >= windowTokens are cumulative multi-call sums, never context fill.
  const exactContext = usage && usage.contextTokens > 0 ? usage.contextTokens : 0;
  const legacySingleCallContext =
    usage &&
    usage.contextTokens === 0 &&
    usage.latestTurnSteps <= 1 &&
    usage.inputTokens > 0 &&
    usage.inputTokens < windowTokens
      ? usage.inputTokens
      : 0;
  const measuredInput = exactContext || legacySingleCallContext;
  const measured = measuredInput > 0;
  const cachedTokens = exactContext
    ? Math.min(exactContext, usage?.lastCachedTokens ?? 0)
    : legacySingleCallContext
      ? Math.min(legacySingleCallContext, usage?.cachedTokens ?? 0)
      : 0;
  const billedTurnTokens =
    usage && usage.inputTokens > 0 && (!measured || usage.inputTokens > measuredInput * 1.15)
      ? usage.inputTokens
      : 0;

  if (measured && measuredInput > estimatedTotal) {
    const engineOverhead = measuredInput - estimatedTotal;
    // Keep TaCos tool schemas accurate and attribute CLI system prompt, native tools,
    // and unmeasured local file/bash outputs to their own transparent row.
    parts.splice(2, 0, {
      id: "engine",
      label: t("Harness & local context"),
      detail: t("CLI prompt, native tools & local reads"),
      tokens: engineOverhead,
      color: "#94a3b8",
    });
  } else if (!measured && usage && usage.baselineContextTokens > 0 && usage.baselineContextTokens < windowTokens) {
    // Anchor legacy multi-step threads using the latest single-step baseline from the same engine.
    const baselineOverhead = Math.min(24_000, Math.max(0, usage.baselineContextTokens - 6_000));
    if (baselineOverhead > 0) {
      parts.splice(2, 0, {
        id: "engine",
        label: t("Harness & local context"),
        detail: t("CLI prompt, native tools & local reads"),
        tokens: baselineOverhead,
        color: "#94a3b8",
      });
    }
  }
  const adjustedEstimatedTotal = parts.reduce((sum, item) => sum + item.tokens, 0);
  const totalTokens = measured ? Math.max(measuredInput, adjustedEstimatedTotal) : adjustedEstimatedTotal;
  const engineLabel = t(HARNESS_LABEL[input.engine] ?? input.engine);
  return { totalTokens, windowTokens, measured, cachedTokens, billedTurnTokens, engineLabel, parts };
}

/** Interactive circular context meter inside the composer toolbar: shows real measured or estimated context composition. */
function ContextRing({
  breakdown,
  messageCount,
  onCompact,
  busy,
}: {
  breakdown: ContextBreakdown;
  messageCount: number;
  onCompact?: () => void;
  busy?: boolean;
}) {
  const t = useT();
  if (messageCount <= 0 || breakdown.totalTokens <= 0) return null;
  const pct = Math.max(1, Math.min(100, Math.round((breakdown.totalTokens / breakdown.windowTokens) * 100)));
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - pct / 100);
  const stroke = pct >= 85 ? "#d93025" : pct >= 65 ? "#9a5b13" : "#0d0d0d";
  const prefix = breakdown.measured ? "" : "~";
  const totalLabel = formatCompactTokens(breakdown.totalTokens);
  const windowLabel = formatCompactTokens(breakdown.windowTokens);

  return (
    <Menu
      width={304}
      align="right"
      ariaLabel={t("Context composition")}
      triggerClassName="inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-1.5 text-caption tabular-nums text-faint transition-colors hover:bg-elevated hover:text-text"
      trigger={
        <span data-testid="context-meter" className="inline-flex items-center gap-1">
          <svg width="15" height="15" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
            <circle cx="9" cy="9" r={radius} fill="none" stroke="var(--color-border)" strokeWidth="2" />
            <circle
              cx="9"
              cy="9"
              r={radius}
              fill="none"
              stroke={stroke}
              strokeWidth="2"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              strokeLinecap="round"
              transform="rotate(-90 9 9)"
            />
          </svg>
          <span>{pct}%</span>
        </span>
      }
    >
      {(close) => (
        <div data-testid="context-meter-menu" className="px-2 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-small font-medium text-text">
              {breakdown.measured ? t("Context composition") : t("Context composition")}
            </span>
            <span className="flex items-center gap-1.5 text-caption tabular-nums text-muted">
              <span>{prefix}{totalLabel} / {windowLabel}</span>
              <span className="rounded bg-elevated px-1.5 py-0.5 text-caption font-medium text-text">{pct}%</span>
            </span>
          </div>

          <div
            className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-elevated"
            role="img"
            aria-label={t("Context composition")}
          >
            {breakdown.parts
              .filter((part) => part.tokens > 0)
              .map((part) => {
                const share = (part.tokens / breakdown.totalTokens) * 100;
                return (
                  <div
                    key={part.id}
                    title={`${part.label}: ${prefix}${formatCompactTokens(part.tokens)} (${Math.max(1, Math.round(share))}%)`}
                    style={{ width: `${Math.max(share, 1.5)}%`, backgroundColor: part.color }}
                    className="h-full border-r border-overlay last:border-r-0"
                  />
                );
              })}
          </div>

          <div className="mt-2.5 space-y-1.5">
            {breakdown.parts.map((part) => {
              const rawShare = part.tokens > 0 ? (part.tokens / breakdown.totalTokens) * 100 : 0;
              const shareText = part.tokens <= 0 ? "—" : rawShare < 1 ? "<1%" : `${Math.round(rawShare)}%`;
              return (
                <div key={part.id} className="flex items-center justify-between gap-2 text-small">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: part.tokens > 0 ? part.color : "var(--color-border-strong)" }}
                      aria-hidden
                    />
                    <span className={`shrink-0 ${part.muted ? "text-faint" : "text-text"}`}>{part.label}</span>
                    {part.detail && (
                      <span className="min-w-0 truncate text-caption text-faint" title={part.detail}>
                        {part.detail}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                    <span className={part.muted ? "text-caption text-faint" : "text-caption text-muted"}>
                      {part.tokens > 0 ? `${prefix}${formatCompactTokens(part.tokens)}` : "0"}
                    </span>
                    <span className="w-8 text-right text-caption text-faint">
                      {shareText}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border-soft pt-2 text-caption tabular-nums text-faint">
            <span
              className="truncate"
              title={
                breakdown.billedTurnTokens > 0
                  ? t("Last turn billed total across tool calls: {count}", {
                      count: formatCompactTokens(breakdown.billedTurnTokens),
                    })
                  : undefined
              }
            >
              {breakdown.measured && breakdown.cachedTokens > 0
                ? t("{harness} cache hit ({count})", {
                    harness: breakdown.engineLabel,
                    count: formatCompactTokens(breakdown.cachedTokens),
                  })
                : breakdown.measured
                  ? t("Measured last turn · {window} window", { window: windowLabel })
                  : breakdown.billedTurnTokens > 0
                    ? t("Estimated · multi-step turn used {count}", {
                        count: formatCompactTokens(breakdown.billedTurnTokens),
                      })
                    : t("Estimated from injected context · {window} window", { window: windowLabel })}
            </span>
            {onCompact && !busy && (
              <button
                type="button"
                onClick={() => {
                  close();
                  onCompact();
                }}
                className="shrink-0 font-medium text-text hover:underline"
              >
                /compact
              </button>
            )}
          </div>
        </div>
      )}
    </Menu>
  );
}

function Composer({
  workspaceId,
  value,
  onChange,
  onSubmit,
  busy,
  onStop,
  placeholder,
  submitDisabled,
  inputRef,
  actions,
  rightActions,
  onNew,
  onLocalCommand,
  canFork = false,
  skills,
  onSkillsMenuOpen,
  engine,
  queueWhileBusy,
  temporary,
  uploadsDisabled,
}: {
  workspaceId: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text: string, attachments: AgentAttachment[]) => void | boolean | Promise<void | boolean>;
  busy?: boolean;
  onStop?: () => void;
  placeholder: string;
  submitDisabled?: boolean;
  inputRef?: { current: HTMLTextAreaElement | null };
  // Left-aligned chips (permission, project, temporary).
  actions?: ReactNode;
  // Right-aligned chips (harness/model, context ring) immediately before Send.
  rightActions?: ReactNode;
  onNew?: () => void;
  /** Execute a local TaCos slash command (/new, /clear, /temporary, /fork, /context, /settings) immediately. */
  onLocalCommand?: (command: string) => boolean;
  /** Whether /fork is available in the current composer context (active conversation with messages). */
  canFork?: boolean;
  // Local and team skills available to invoke via "@" or the "+" menu.
  skills?: AgentSkill[];
  /** Refresh skills when the "+" menu opens if the cached list is stale. */
  onSkillsMenuOpen?: () => void;
  /** Currently selected engine; typing "/" at start lists its native, RPC, custom, and local commands. */
  engine?: AgentEngineId;
  // Workspace admins may add and delete the skill folders Codex reads on this machine.
  // While a turn runs, Send takes the message anyway and the caller queues it.
  queueWhileBusy?: boolean;
  /** design-final p04/05: a temporary chat's card has a dashed border. */
  temporary?: boolean;
  uploadsDisabled?: boolean;
}) {
  const router = useRouter();
  const t = useT();
  const { scope } = useUI();
  const box = useRef<HTMLTextAreaElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  // The "+" menu steals focus on click, so remember where the caret was when the
  // textarea last had it.
  const caret = useRef(0);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [slash, setSlash] = useState<{ query: string } | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(0);
  const choices = useAgentModelChoices(workspaceId, scope, engine ?? "codex", Boolean(engine));
  const matches = mention ? matchSkills(skills ?? [], mention.query) : [];
  // Plugin skills can shadow a plain skill of the same name; one row per token.
  const visibleSkills = useMemo(() => {
    const seen = new Set<string>();
    return (skills ?? []).filter((skill) => {
      const key = skillToken(skill).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [skills]);
  type SlashEntry =
    | { kind: "command"; cmd: HarnessCommand }
    | { kind: "skill"; skill: AgentSkill; token: string };
  const allSlashEntries: SlashEntry[] = useMemo(() => {
    if (!engine) return [];
    const rawCommands = commandsForHarness(engine, choices.commands, { includeLocal: Boolean(onLocalCommand) });
    const filteredCommands = rawCommands.filter((cmd) => (cmd.name === "fork" ? canFork : true));
    const entries: SlashEntry[] = filteredCommands.map((cmd) => ({ kind: "command", cmd }));
    if (engine === "codex" && visibleSkills.length > 0) {
      for (const skill of visibleSkills) {
        entries.push({ kind: "skill", skill, token: skillToken(skill) });
      }
    }
    return entries;
  }, [engine, choices.commands, onLocalCommand, canFork, visibleSkills]);
  const slashEntries: SlashEntry[] = useMemo(() => {
    if (!slash || !engine) return [];
    const q = slash.query.trim().toLowerCase();
    if (!q) return allSlashEntries;
    return allSlashEntries.filter((entry) => {
      if (entry.kind === "command") {
        const desc = entry.cmd.description;
        const localized = desc ? t(desc).toLowerCase() : "";
        return (
          entry.cmd.name.toLowerCase().includes(q) ||
          desc.toLowerCase().includes(q) ||
          localized.includes(q)
        );
      }
      return (
        entry.token.toLowerCase().includes(q) ||
        entry.skill.description.toLowerCase().includes(q)
      );
    });
  }, [slash, engine, allSlashEntries, t]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);
  useEffect(() => {
    if (!mention && !slash) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      // A press on the list itself must not close it: the pick runs on click, and a
      // mousedown that already cleared `mention` left the row with nothing to insert.
      if (box.current?.contains(target) || panel.current?.contains(target)) return;
      setMention(null);
      setSlash(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [mention, slash]);

  function syncMention(next: string, pos: number) {
    // Leading slash command menu for the active engine (switches live when engine switches).
    const before = next.slice(0, pos);
    const slashMatch = /^\/([^\s/]{0,32})$/.exec(before);
    if (slashMatch && engine && allSlashEntries.length > 0) {
      setMention(null);
      setSlash({ query: slashMatch[1] });
      setActive(0);
      return;
    }
    setSlash(null);
    const found = /(?:^|\s)@([A-Za-z0-9_.:-]{0,40})$/.exec(before);
    if (!found || (skills ?? []).length === 0) return setMention(null);
    const query = found[1];
    // Nothing to offer means nothing to show: keep the "@" as plain text.
    if (query && matchSkills(skills ?? [], query).length === 0) return setMention(null);
    setMention({ start: pos - query.length - 1, query });
    setActive(0);
  }

  function pickSlashEntry(entry: SlashEntry) {
    const pos = box.current?.selectionStart ?? value.length;
    setSlash(null);
    if (entry.kind === "skill") {
      writeToken(0, pos, `@${entry.token} `);
      return;
    }
    if (entry.cmd.source === "tacos" && onLocalCommand) {
      onChange("");
      onLocalCommand(entry.cmd.name);
      return;
    }
    writeToken(0, pos, `/${entry.cmd.name} `);
  }

  function writeToken(start: number, end: number, token: string) {
    const next = `${value.slice(0, start)}${token}${value.slice(end)}`;
    onChange(next);
    setMention(null);
    const pos = start + token.length;
    caret.current = pos;
    requestAnimationFrame(() => {
      const el = box.current;
      el?.focus();
      el?.setSelectionRange(pos, pos);
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  function insertSkill(skill: AgentSkill) {
    if (!mention) return;
    const caret = box.current?.selectionStart ?? value.length;
    writeToken(mention.start, caret, `@${skillToken(skill)} `);
  }

  // The "+" menu inserts at the caret instead of replacing an "@" the user typed.
  function insertSkillFromMenu(skill: AgentSkill) {
    const at = Math.min(caret.current, value.length);
    const needsSpace = at > 0 && !/\s/.test(value[at - 1]);
    writeToken(at, at, `${needsSpace ? " " : ""}@${skillToken(skill)} `);
  }

  // Previews stay valid while their chips are up, so they are revoked only on the way out.
  const previews = useRef(new Set<string>());
  useEffect(
    () => () => {
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    []
  );

  function forgetPreview(item: ComposerAttachment) {
    if (!item.previewUrl) return;
    URL.revokeObjectURL(item.previewUrl);
    previews.current.delete(item.previewUrl);
  }

  function addFiles(files: FileList | File[] | null | undefined) {
    if (!files?.length || busy || uploadsDisabled) return;
    setAttachError(null);
    const room = AGENT_ATTACHMENT_MAX_COUNT - attachments.length;
    const list = Array.from(files);
    if (list.length > room) setAttachError(t("At most {n} files per message", { n: AGENT_ATTACHMENT_MAX_COUNT }));
    for (const file of list.slice(0, Math.max(room, 0))) {
      const image = file.type.startsWith("image/");
      const item: ComposerAttachment = {
        key: crypto.randomUUID(),
        name: file.name,
        image,
        previewUrl: image ? URL.createObjectURL(file) : undefined,
      };
      if (item.previewUrl) previews.current.add(item.previewUrl);
      setAttachments((prev) => [...prev, item]);
      uploadPageFile(workspaceId, AGENT_DRAFT_PAGE, file).then(
        ({ id }) => setAttachments((prev) => prev.map((entry) => (entry.key === item.key ? { ...entry, id } : entry))),
        (err: unknown) => {
          forgetPreview(item);
          setAttachments((prev) => prev.filter((entry) => entry.key !== item.key));
          setAttachError(`${file.name}: ${t(err instanceof Error ? err.message : "Upload failed")}`);
        }
      );
    }
  }

  function removeAttachment(item: ComposerAttachment) {
    forgetPreview(item);
    setAttachments((prev) => prev.filter((entry) => entry.key !== item.key));
  }

  const uploading = attachments.some((item) => !item.id);

  async function submitComposer() {
    if ((busy && !queueWhileBusy) || uploading || submitDisabled) return;
    const text = value.trim();
    if (!text && attachments.length === 0) return;
    if (attachments.length === 0 && onLocalCommand) {
      const parsed = parseLeadingSlashCommand(text);
      if (parsed && isLocalTacosCommand(parsed.command)) {
        if (onLocalCommand(parsed.command)) {
          onChange("");
          setSlash(null);
          return;
        }
      }
    }
    const accepted = await onSubmit(
      text,
      attachments.map(({ id, name, image }) => ({ id: id!, name, image }))
    );
    if (accepted === false) return;
    attachments.forEach(forgetPreview);
    setAttachments([]);
    setAttachError(null);
  }

  const canSend = Boolean(value.trim() || attachments.length) && !uploading;
  // With text typed during a run the button queues it; with nothing typed it stops the run.
  const stopping = Boolean(busy) && !(queueWhileBusy && canSend);

  return (
    <div
      className={`relative rounded-[15px] border bg-bg px-2.5 pb-2 pt-2 shadow-[0_2px_10px_rgba(13,13,13,0.04)] transition-[border-color,box-shadow] duration-150 ease-out focus-within:border-[#b5b5b5] focus-within:shadow-[0_0_0_3px_var(--color-active),0_4px_14px_rgba(13,13,13,0.05)] ${temporary ? "border-dashed border-border-strong" : "border-border-strong"}`}
      onDragOver={(event) => {
        if (busy) return;
        event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        addFiles(event.dataTransfer.files);
      }}
    >
      {slash && slashEntries.length > 0 && (
        <div
          ref={panel}
          data-testid="harness-slash-menu"
          className="tacos-popover-enter origin-bottom absolute inset-x-0 bottom-full z-50 mb-2 overflow-hidden rounded-xl bg-overlay shadow-[var(--shadow-popover)]"
        >
          <div className="flex items-center justify-between px-3 pb-1 pt-2 text-caption text-faint">
            <span className="font-medium">
              {t("{harness} commands", { harness: t(HARNESS_LABEL[engine ?? ""] ?? engine ?? "Harness") })}
              <span className="ml-1.5 tabular-nums opacity-70">{slashEntries.length}</span>
            </span>
            <span>↑↓ Enter</span>
          </div>
          <div className="max-h-[268px] overflow-y-auto p-1">
            {slashEntries.map((entry, index) => {
              const key = entry.kind === "command" ? `cmd:${entry.cmd.name}` : `skill:${entry.skill.path}`;
              const labelText = entry.kind === "command" ? `/${entry.cmd.name}` : `@${entry.token}`;
              const hint = entry.kind === "command" ? entry.cmd.argumentHint : undefined;
              const desc = entry.kind === "command" ? (entry.cmd.description ? t(entry.cmd.description) : "") : entry.skill.description;
              const badge =
                entry.kind === "skill"
                  ? t("Skill")
                  : entry.cmd.source === "rpc"
                    ? "RPC"
                    : entry.cmd.source === "tacos"
                      ? t("Session")
                      : entry.cmd.source === "custom"
                        ? t("Custom")
                        : entry.cmd.source === "discovered"
                          ? t("Native")
                          : null;
              return (
                <button
                  key={key}
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pickSlashEntry(entry);
                  }}
                  onMouseEnter={() => setActive(index)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                    index === active ? "bg-elevated" : ""
                  }`}
                >
                  <span className="shrink-0 font-mono text-small font-medium text-text">{labelText}</span>
                  {hint && <span className="max-w-[140px] shrink-0 truncate font-mono text-caption text-faint">{hint}</span>}
                  <span className="min-w-0 flex-1 truncate text-small text-muted" title={desc}>{desc}</span>
                  {badge && (
                    <span className="shrink-0 rounded-full bg-surface px-1.5 text-caption text-faint">{badge}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {mention && matches.length > 0 && (
        <div
          ref={panel}
          className="tacos-popover-enter origin-bottom absolute inset-x-0 bottom-full z-50 mb-2 overflow-hidden rounded-xl bg-overlay shadow-[var(--shadow-popover)]"
        >
          <div className="flex items-center justify-between px-3 pb-1 pt-2 text-caption text-faint">
            <span className="font-medium">{t("Skills")}</span>
            <span>↑↓ Enter</span>
          </div>
          <div className="max-h-[264px] overflow-y-auto p-1">
            {matches.map(({ skill, token }, index) => (
              <button
                key={skill.path}
                type="button"
                // Pick on mouse-down: any listener that closes the list on a press outside
                // the textarea runs later in the bubble, so it can no longer cancel the pick.
                // preventDefault keeps focus in the textarea so typing can continue.
                onMouseDown={(event) => {
                  event.preventDefault();
                  insertSkill(skill);
                }}
                onClick={() => insertSkill(skill)}
                onMouseEnter={() => setActive(index)}
                className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  index === active ? "bg-elevated" : ""
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-text">@{token}</span>
                  <span className="mt-0.5 block truncate text-small text-muted" title={skill.description}>
                    {skill.description}
                  </span>
                </span>
                <span className="mt-1 shrink-0 rounded-full border border-border px-1.5 text-caption leading-[1.36] text-faint">
                  {skill.path.startsWith("workspace:") ? t("Team") : t(skill.name.includes(":") ? "plugin" : skill.scope)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      {attachments.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1.5 px-1.5 pt-1">
          {attachments.map((item) => (
            <span
              key={item.key}
              className={`flex max-w-full items-center gap-1 rounded-full border border-border bg-elevated py-0.5 pl-1 pr-1.5 text-small text-muted ${item.id ? "" : "opacity-60"}`}
            >
              {item.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.previewUrl} alt="" className="h-6 w-6 shrink-0 rounded object-cover" />
              ) : (
                <FileText size={14} className="shrink-0 text-faint" />
              )}
              <span className="max-w-[160px] truncate" title={item.id ? item.name : t("Uploading…")}>
                {item.name}
              </span>
              <button
                type="button"
                onClick={() => removeAttachment(item)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-faint transition-colors hover:bg-surface hover:text-text"
                aria-label={t("Remove attachment")}
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      {attachError && <p className="px-2 pb-1 text-small text-danger">{attachError}</p>}
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          addFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <textarea
        ref={(el) => {
          box.current = el;
          if (inputRef) inputRef.current = el;
        }}
        value={value}
        rows={1}
        placeholder={placeholder}
        onPaste={(event) => {
          if (shouldTreatPasteAsFiles(event.clipboardData)) {
            const files = event.clipboardData?.files;
            if (files?.length) {
              event.preventDefault();
              addFiles(files);
            }
          }
        }}
        onChange={(event) => {
          onChange(event.target.value);
          caret.current = event.target.selectionStart ?? event.target.value.length;
          syncMention(event.target.value, event.target.selectionStart ?? event.target.value.length);
        }}
        onSelect={(event) => {
          caret.current = event.currentTarget.selectionStart ?? 0;
        }}
        onKeyDown={(event) => {
          const composing = event.nativeEvent.isComposing || event.keyCode === 229;
          if (composing) return;
          if (slash && slashEntries.length > 0) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => (index + 1) % slashEntries.length);
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => (index - 1 + slashEntries.length) % slashEntries.length);
              return;
            }
            if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
              event.preventDefault();
              pickSlashEntry(slashEntries[Math.min(active, slashEntries.length - 1)]);
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setSlash(null);
              return;
            }
          }
          if (mention && matches.length > 0) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => (index + 1) % matches.length);
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => (index - 1 + matches.length) % matches.length);
              return;
            }
            if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
              event.preventDefault();
              insertSkill(matches[active].skill);
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setMention(null);
              return;
            }
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (!busy || queueWhileBusy) submitComposer();
          }
        }}
        className="max-h-[220px] min-h-[30px] w-full resize-none bg-transparent px-2.5 pt-2 text-body leading-relaxed outline-none placeholder:text-faint"
      />
      {/* One row, the model name truncating first. Only a card too narrow for that wraps, so
          the send button never leaves it. z-10 keeps open menus above the row under the card. */}
      <div data-agent-composer-toolbar className="@container relative z-10 mt-1 px-0.5 pb-0.5">
        <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5 @[380px]:flex-nowrap max-[600px]:flex-wrap">
          <div className="flex min-w-0 items-center gap-0.5 max-[600px]:w-full">
            {!onNew && (<button
              type="button"
              disabled={busy && !queueWhileBusy}
              onClick={() => fileInput.current?.click()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-40 max-[600px]:h-9 max-[600px]:w-9"
              aria-label={t("Attach files")}
              title={t("Attach files")}
            >
              <Paperclip size={15} />
            </button>)}
            {onNew && (
              <Menu
                width={260}
                align="left"
                ariaLabel={t("Attach files or skills")}
                onOpenChange={(open) => {
                  if (open) onSkillsMenuOpen?.();
                }}
                triggerClassName="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-muted transition-[color,background-color,scale] duration-120 ease-out hover:bg-elevated hover:text-text active:scale-[0.94] max-[600px]:h-9 max-[600px]:w-9"
                trigger={<Plus size={15} />}
              >
                {(close) => (
                  <>
                    <MenuItem
                      onSelect={() => {
                        close();
                        fileInput.current?.click();
                      }}
                    >
                      <Paperclip size={13} /> {t("Attach files…")}
                    </MenuItem>
                    <MenuSeparator />
                    {/* Skills are managed under Settings › Skills (both local and team skills). */}
                    <MenuItem
                      onSelect={() => {
                        close();
                        router.push(`/${workspaceId}/settings#skills`);
                      }}
                    >
                      <Wrench size={13} /> {t("Workspace skills…")}
                    </MenuItem>
                    {/* The same skills "@" offers, without having to remember a name. */}
                    {visibleSkills.length > 0 ? (
                      <>
                        <div className="px-2 pb-1 pt-2 text-caption font-medium text-faint">
                          {t("Skills")}
                        </div>
                        {visibleSkills.map((skill) => (
                          <MenuItem
                            key={skill.path}
                            onSelect={() => {
                              insertSkillFromMenu(skill);
                              close();
                            }}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5">
                                <span className="truncate">@{skillToken(skill)}</span>
                                {skill.path.startsWith("workspace:") && (
                                  <span className="shrink-0 rounded-full bg-surface px-1.5 text-caption text-faint">{t("Team")}</span>
                                )}
                              </span>
                              <span
                                className="block truncate text-caption text-faint"
                                title={skill.description}
                              >
                                {skill.description}
                              </span>
                            </span>
                          </MenuItem>
                        ))}
                      </>
                    ) : (
                      <div className="mt-1 px-2 py-1.5 text-small text-faint">
                        {t("No skills found on this machine.")}
                      </div>
                    )}
                    <MenuSeparator />
                    <MenuItem
                      onSelect={() => {
                        close();
                        onNew();
                      }}
                    >
                      <Plus size={13} /> {t("New conversation")}
                    </MenuItem>
                  </>
                )}
              </Menu>
            )}
            <div className="flex min-w-0 items-center gap-0.5 whitespace-nowrap max-[600px]:flex-1">
              {actions}
            </div>
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-1 max-[600px]:ml-0 max-[600px]:w-full max-[600px]:justify-between">
            <div className="flex min-w-0 items-center gap-1">
              {rightActions}
            </div>
            <button
              type="button"
              onClick={() => (stopping && onStop ? onStop() : submitComposer())}
              disabled={!stopping && (!canSend || submitDisabled)}
              className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] transition-[color,background-color,opacity,scale] duration-120 ease-out active:enabled:scale-[0.95] disabled:bg-elevated disabled:text-faint max-[600px]:h-9 max-[600px]:w-9 ${stopping ? "bg-text text-bg hover:bg-accent-hover" : "bg-accent text-white hover:bg-accent-hover"}`}
              aria-label={t(stopping ? "Stop" : busy ? "Send after this reply" : "Send")}
              title={t(stopping ? "Stop" : busy ? "Send after this reply" : "Send")}
            >
              {stopping ? <Square size={11} fill="currentColor" /> : <ArrowUp size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// design-final p04/01, p04/05, p04/06: a new chat with My agent. The harness chip changes this
// chat only; Temporary starts a chat that uses no memory and keeps none.
function StartComposer({
  projects,
  engines,
  agentEngine,
  models,
  defaultModel,
  skills,
  onSkillsMenuOpen,
  projectId,
  engine,
  model,
  effort,
  approval,
  temporary,
  openSuggestions = [],
  busy,
  error,
  onProject,
  onEngine,
  onModel,
  onApproval,
  onLocalCommand,
  onStart,
  workspaceId,
  serverMode = false,
}: {
  workspaceId: string;
  serverMode?: boolean;
  projects: ProjectOption[];
  engines: AgentHarnessOption[];
  agentEngine: string;
  models: CodexModel[];
  defaultModel: string;
  skills: AgentSkill[];
  onSkillsMenuOpen?: () => void;
  projectId: string;
  engine: AgentEngineId;
  model: string;
  effort: string;
  approval: AgentApproval;
  temporary: boolean;
  openSuggestions?: Suggestion[];
  busy: boolean;
  error: string | null;
  onProject: (projectId: string) => void;
  onEngine: (engine: AgentEngineId) => void;
  onModel: (model: string, effort: string) => void;
  onApproval: (approval: AgentApproval) => void;
  onLocalCommand: (command: string) => boolean;
  onStart: (text: string, attachments: AgentAttachment[]) => Promise<boolean>;
}) {
  const t = useT();
  const [text, setText] = useDraft("agent-new", "new", "");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const starters = [
    t("Sort my open tasks for this week"),
    t("Summarize recent project updates"),
    t("Draft a new task from my notes"),
  ];
  const submit = async (message: string, attachments: AgentAttachment[]) => {
    if ((!message.trim() && attachments.length === 0) || busy) return false;
    const accepted = await onStart(message.trim(), attachments);
    if (accepted) setText("");
    return accepted;
  };
  return (
    <div className="tacos-phi-stage relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
      <div className="flex flex-1 flex-col items-center overflow-y-auto px-5 pb-6 max-[600px]:px-3.5">
        <div className="tacos-phi-column flex flex-col" data-testid="agent-start">
          {/* 38.2% (1/φ²) Dual-Anchor Hero */}
          <div className="tacos-phi-hero flex flex-col items-center">
            <span className="mb-[13px] inline-flex items-center gap-1.5 rounded-full border border-border-soft bg-surface px-3 py-1 text-meta text-muted">
              {temporary ? (
                <>
                  <EyeOff size={12.5} className="shrink-0 text-[#9a5b13]" aria-hidden />
                  <span>{t("Temporary chat · No memory used or saved")}</span>
                </>
              ) : (
                <>
                  <Bot size={13} className="shrink-0 text-[#4a2f2f]" aria-hidden />
                  <span>{t("My agent · Memory on")}</span>
                </>
              )}
            </span>
            <h2 className="tacos-zh-punct-center text-center text-heading font-semibold text-text">
              {t(temporary ? "Temporary chat" : "What should we work on?")}
            </h2>
          </div>

          {/* 61.8% (1/φ) Dual-Anchor Composer */}
          <div className="tacos-phi-composer">
            <Composer
              workspaceId={workspaceId}
              value={text}
              onChange={setText}
              busy={busy}
              onSubmit={submit}
              placeholder={t("Message My agent")}
              inputRef={inputRef}
              onNew={() => setText("")}
              onLocalCommand={(cmd) => {
                if (cmd === "new" || cmd === "clear") {
                  setText("");
                  return true;
                }
                return onLocalCommand(cmd);
              }}
              skills={skills}
              onSkillsMenuOpen={onSkillsMenuOpen}
              engine={engine}
              temporary={temporary}
              actions={
                <>
                  <PermissionModeChip value={approval} onChange={onApproval} disabled={busy} />
                  <div data-agent-composer-project className="min-w-0 max-[600px]:flex-1">
                    <ProjectChip projects={projects} value={projectId} onChange={onProject} disabled={busy} />
                  </div>
                </>
              }
              rightActions={
                <ChatHarnessChip
                  workspaceId={workspaceId}
                  engines={engines}
                  agentEngine={agentEngine}
                  value={engine}
                  onEngine={onEngine}
                  models={models}
                  defaultModel={defaultModel}
                  model={model}
                  effort={effort}
                  onModel={onModel}
                  disabled={busy}
                  serverMode={serverMode}
                  align="right"
                />
              }
            />
            {!text.trim() && !busy && (
              <div className="mt-[21px] flex flex-wrap items-center justify-center gap-2" data-testid="agent-starter-prompts">
                {starters.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => {
                      setText(prompt);
                      requestAnimationFrame(() => inputRef.current?.focus());
                    }}
                    className="inline-flex min-h-8 items-center rounded-[8px] border border-border bg-bg px-3 py-1.5 text-center text-small leading-snug text-muted transition-[color,background-color,border-color,scale] duration-120 ease-out hover:border-border-strong hover:bg-active hover:text-text active:scale-[0.98]"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </div>
          {error && <div className="mt-2 px-2 text-small text-danger">{t(error)}</div>}
        </div>
      </div>
    </div>
  );
}

// What the empty-state composer should look like when /agent is reopened. Kept per
// workspace (project ids only make sense there) and per browser, like the sidebar width.
const PREFS_KEY = "tacos.agent.prefs";

type AgentDraftPrefs = {
  project: string;
  visibility: "private" | "shared";
  engine: AgentEngineId;
  model: string;
  effort: string;
  approval: AgentApproval;
};

export function AgentWorkspace({
  workspaceId,
  viewerId,
  viewer,
  ready,
  engines,
  defaultEngine,
  modelsByEngine,
  skills: initialSkills,
  loadLocalSkills,
  serverMode = false,
  codexDefault,
  projects,
  pages = [],
  issues = [],
  artifacts = [],
  memories = [],
  openSuggestions = [],
  threads,
  hasMoreThreads = false,
  active,
  activeProjectBriefTokens = 0,
  activeLatestUsage = null,
  myAgent,
  rowStates,
  notSetUp = [],
  activeView = null,
  startTemporary = false,
}: {
  activeView?: MyAgentThreadView | null;
  /** Opened from Temporary in an open chat: the new chat starts temporary. */
  startTemporary?: boolean;
  workspaceId: string;
  viewerId: string;
  viewer?: SidebarViewer;
  /** Harnesses that are on but not ready: listed in the new chat's harness menu as "Not set up". */
  notSetUp?: AgentHarnessOption[];
  myAgent: MyAgentHeader;
  rowStates: Record<string, MyAgentRowState>;
  ready: boolean;
  engines: AgentHarnessOption[];
  defaultEngine: AgentEngineId;
  modelsByEngine: ModelsByEngine;
  skills: AgentSkill[];
  loadLocalSkills: boolean;
  serverMode?: boolean;
  codexDefault: { model: string; effort: string };
  projects: ProjectOption[];
  pages?: InspectorPageRef[];
  issues?: IssueRefEntry[];
  artifacts?: ArtifactRefEntry[];
  memories?: InspectorMemoryItem[];
  openSuggestions?: Suggestion[];
  threads: AgentThread[];
  hasMoreThreads?: boolean;
  active: AgentThreadDetail | null;
  activeProjectBriefTokens?: number;
  activeLatestUsage?: LatestThreadUsage | null;
}) {
  const t = useT();
  const router = useRouter();
  const [localSkills, setLocalSkills] = useState<AgentSkill[] | null>(null);
  const [prevInitialSkills, setPrevInitialSkills] = useState(initialSkills);
  if (initialSkills !== prevInitialSkills) {
    setPrevInitialSkills(initialSkills);
    if (localSkills !== null) setLocalSkills(null);
  }
  const skills = localSkills ?? initialSkills;
  const lastSkillsRefreshRef = useRef<number>(0);
  const skillsInFlightRef = useRef<AbortController | null>(null);
  const refreshSkills = useCallback(async (force = false) => {
    skillsInFlightRef.current?.abort();
    const controller = new AbortController();
    skillsInFlightRef.current = controller;
    try {
      const url = `/api/internal/${workspaceId}/agent/choices?skills=1${force ? "&refresh=1" : ""}`;
      const result = await readJson(
        url,
        (data): data is { skills: AgentSkill[] } =>
          !!data && typeof data === "object" && "skills" in data && Array.isArray(data.skills),
        controller.signal
      );
      if (!controller.signal.aborted) {
        setLocalSkills(result.skills);
        lastSkillsRefreshRef.current = Date.now();
      }
    } catch {
      /* The existing composer need not wait for optional skills. */
    } finally {
      if (skillsInFlightRef.current === controller) skillsInFlightRef.current = null;
    }
  }, [workspaceId]);
  const refreshSkillsIfStale = useCallback(() => {
    if (Date.now() - lastSkillsRefreshRef.current > 5_000) {
      void refreshSkills(false);
    }
  }, [refreshSkills]);
  useEffect(() => {
    if (!loadLocalSkills) {
      lastSkillsRefreshRef.current = Date.now();
      return;
    }
    const controller = new AbortController();
    skillsInFlightRef.current = controller;
    void readJson(
      `/api/internal/${workspaceId}/agent/choices?skills=1`,
      (data): data is { skills: AgentSkill[] } =>
        !!data && typeof data === "object" && "skills" in data && Array.isArray(data.skills),
      controller.signal
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          setLocalSkills(result.skills);
          lastSkillsRefreshRef.current = Date.now();
        }
      })
      .catch(() => {
        /* The existing composer need not wait for optional skills. */
      });
    return () => {
      controller.abort();
      if (skillsInFlightRef.current === controller) skillsInFlightRef.current = null;
    };
  }, [loadLocalSkills, workspaceId]);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [optimisticLaunch, setOptimisticLaunch] = useState<OptimisticLaunch | null>(null);
  const [optimisticActive, setOptimisticActive] = useState<AgentThreadDetail | null>(null);
  const [optimisticFirstTurn, setOptimisticFirstTurn] = useState<OptimisticFirstTurn | null>(null);
  const [optimisticThreads, setOptimisticThreads] = useState<AgentThread[]>([]);
  const [prevServerActiveId, setPrevServerActiveId] = useState<string | null>(active?.id ?? null);
  const serverActiveId = active?.id ?? null;
  if (serverActiveId !== prevServerActiveId) {
    setPrevServerActiveId(serverActiveId);
    if (optimisticLaunch) setOptimisticLaunch(null);
    if (optimisticActive) setOptimisticActive(null);
    if (optimisticFirstTurn && serverActiveId !== optimisticFirstTurn.threadId) {
      setOptimisticFirstTurn(null);
    }
  }
  const mergedThreads = useMemo(() => {
    if (optimisticThreads.length === 0) return threads;
    const known = new Set(threads.map((item) => item.id));
    const extras = optimisticThreads.filter((item) => !item.temporary && !known.has(item.id));
    return extras.length > 0 ? [...extras, ...threads] : threads;
  }, [optimisticThreads, threads]);
  const displayedActive = active ?? optimisticActive;
  const clearOptimistic = useCallback(() => {
    setOptimisticLaunch(null);
    setOptimisticActive(null);
    setOptimisticFirstTurn(null);
  }, []);
  // This component stays mounted across threads, so New chat would come back still busy.
  if (starting && active) setStarting(false);
  const [drawer, setDrawer] = useState(false);
  const runningThreadIds = useRunningThreadIds();
  useEffect(() => {
    purgeLegacyFailedDrafts();
  }, []);
  const {scope}=useUI();
  const settingsHref = useMyAgentSettingsHref();
  const [sidebarClosed,setSidebarClosed]=useStoredJson(`tacos.agent.sidebar.closed.${scope}`,false);
  const [inspectorPref, setInspectorPref] = useStoredJson<boolean | null>(`tacos.agent.inspector.open.v2.${scope}`, null);
  const inspectorOpen = inspectorPref ?? false;
  const toggleInspector = useCallback(() => {
    setInspectorPref((prev) => !(prev ?? false));
  }, [setInspectorPref]);
  const handleStartLocalCommand = useCallback(
    (command: string): boolean => {
      switch (command) {
        case "temporary":
          setDraftTemporary((prev) => !prev);
          return true;
        case "context":
          toggleInspector();
          return true;
        case "settings":
          router.push(settingsHref(workspaceId, "general"), { scroll: false });
          return true;
        case "new":
        case "clear":
          clearOptimistic();
          router.push(`/${workspaceId}/agent`);
          return true;
        default:
          return false;
      }
    },
    [clearOptimistic, router, settingsHref, toggleInspector, workspaceId]
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleInspector();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "n") {
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        clearOptimistic();
        router.push(`/${workspaceId}/agent`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clearOptimistic, router, toggleInspector, workspaceId]);
  // design-final p04/01: a new chat starts in no project, on My agent's own harness.
  const [draftProject, setDraftProject] = useState("");
  const [draftTemporary, setDraftTemporary] = useState(startTemporary);
  const [temporaryFrom, setTemporaryFrom] = useState(startTemporary);
  if (temporaryFrom !== startTemporary) { setTemporaryFrom(startTemporary); setDraftTemporary(startTemporary); }
  const [draftVisibility, setDraftVisibility] = useState<"private" | "shared">("private");
  const [draftEngine, setDraftEngine] = useState<AgentEngineId>(defaultEngine);
  const draftOverridden = useRef(false);
  const startingRef = useRef(false);
  // design-final p16/01: on My agent's own harness a new chat starts with its model and effort.
  const modelPref = (engine: AgentEngineId, model = engine === myAgent.engine ? myAgent.model : "", effort = engine === myAgent.engine ? myAgent.effort : "") =>
    modelPrefFor(
      modelsByEngine[engine] ?? [],
      engine === "codex" ? codexDefault : engine === "api" ? { model: modelsByEngine.api?.[0]?.slug ?? "", effort: "" } : { model: "", effort: "" },
      model,
      effort
    );
  const [draftModel, setDraftModel] = useState(() => modelPref(defaultEngine).model);
  const [draftEffort, setDraftEffort] = useState(() => modelPref(defaultEngine).effort);
  // Sync New Chat defaults when My Agent settings change (unless the user manually switched for this draft).
  useEffect(() => {
    if (draftOverridden.current) return;
    const pref = modelPref(defaultEngine);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraftEngine(defaultEngine);
    setDraftModel(pref.model);
    setDraftEffort(pref.effort);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultEngine, myAgent.engine, myAgent.model, myAgent.effort]);
  // Returning to New Chat resets any single-chat harness override back to My Agent's default.
  const prevActiveId = useRef<string | null>(active?.id ?? null);
  useEffect(() => {
    const nextId = active?.id ?? null;
    if (prevActiveId.current && !nextId) {
      draftOverridden.current = false;
      const pref = modelPref(defaultEngine);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDraftEngine(defaultEngine);
      setDraftModel(pref.model);
      setDraftEffort(pref.effort);
    }
    prevActiveId.current = nextId;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);
  const [draftApproval, setDraftApproval] = useState<AgentApproval>(myAgent.approval ?? "ask");
  const codexReady = engines.some((option) => option.id === "codex" && option.available);
  const options = availableEngines(engines);
  const prefsKey = `${PREFS_KEY}.${workspaceId}`;
  const current = useRef<AgentDraftPrefs>({
    project: draftProject,
    visibility: draftVisibility,
    engine: draftEngine,
    model: draftModel,
    effort: draftEffort,
    approval: draftApproval,
  });

  // Restored after mount so the server markup and the first client render agree, and
  // read once so unrelated prop refreshes never overwrite what the user picked.
  useEffect(() => {
    let saved: Partial<AgentDraftPrefs>;
    try {
      const raw = window.localStorage.getItem(prefsKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      saved = parsed;
    } catch {
      return;
    }
    const fallback = current.current;
    const project = projects.some((entry) => entry.id === saved.project)
      ? saved.project!
      : fallback.project;
    // design-final p04/01: switching the harness changes one chat only, so every new chat starts on My agent's default.
    const engine = fallback.engine;
    const { model, effort } = { model: fallback.model, effort: fallback.effort };
    const approval = AGENT_APPROVALS.some((entry) => entry.id === saved.approval)
      ? saved.approval!
      : fallback.approval;
    const visibility = saved.visibility === "shared" ? "shared" : "private";
    setDraftProject(project);
    setDraftVisibility(visibility);
    setDraftEngine(engine);
    setDraftModel(model);
    setDraftEffort(effort);
    setDraftApproval(approval);
    current.current = { project, visibility, engine, model, effort, approval };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function rememberPrefs(patch: Partial<AgentDraftPrefs>) {
    const next = { ...current.current, ...patch };
    current.current = next;
    try {
      window.localStorage.setItem(prefsKey, JSON.stringify(next));
    } catch {
      /* storage unavailable — the choice still applies to this page view */
    }
  }

  function chooseEngine(engine: AgentEngineId) {
    if (engine === draftEngine) return;
    draftOverridden.current = true;
    const { model, effort } = modelPref(engine);
    setDraftEngine(engine);
    setDraftModel(model);
    setDraftEffort(effort);
  }


  async function start(text: string, attachments: AgentAttachment[] = []) {
    if (startingRef.current) return false;
    startingRef.current = true;
    setStarting(true);
    setStartError(null);
    const startedAt = Date.now();
    const createdAt = new Date(startedAt).toISOString();
    const fallbackTitle = text.replace(/\s+/g, " ").trim().slice(0, 60) || attachments[0]?.name || "";
    // Frame 0 optimistic transition: show the user bubble and Thinking state immediately
    // while creating the thread record in the background (~20ms).
    setOptimisticLaunch({
      startedAt,
      createdAt,
      title: fallbackTitle,
      projectId: draftProject,
      engine: draftEngine,
      model: draftModel,
      effort: draftEffort,
      approval: draftApproval,
      temporary: draftTemporary,
      text,
      attachments,
    });
    let result: Awaited<ReturnType<typeof startAgentThreadAction>>;
    try {
      result = await startAgentThreadAction(workspaceId, {
        projectId: draftProject,
        visibility: "private",
        engine: draftEngine,
        model: draftModel,
        effort: draftEffort,
        approval: draftApproval,
        temporary: draftTemporary,
      });
    } catch {
      // A server action from a page opened before the server restarted rejects here; without
      // this the composer would sit on a dead Stop button and look like it cannot send.
      setOptimisticLaunch(null);
      setStartError("Could not reach the server. Reload the window and try again.");
      startingRef.current = false;
      setStarting(false);
      return false;
    }
    if (!result.ok) {
      setOptimisticLaunch(null);
      setStartError(result.error);
      startingRef.current = false;
      setStarting(false);
      return false;
    }
    // Clear the New Chat draft now that the thread exists, hand off directly into Conversation
    // with zero SSR round-trip wait, and sync the URL silently in the background.
    persistDraft(scope, "agent-new", "new", "");
    const threadWithPreview: AgentThread = {
      ...result.data,
      title: result.data.title || fallbackTitle,
      lastPreview: text.replace(/\s+/g, " ").trim().slice(0, 140),
    };
    const detail: AgentThreadDetail = {
      ...threadWithPreview,
      messages: [],
      historyCursor: null,
    };
    if (!threadWithPreview.temporary) {
      setOptimisticThreads((prev) => [threadWithPreview, ...prev.filter((item) => item.id !== threadWithPreview.id)]);
    }
    setOptimisticFirstTurn({
      threadId: threadWithPreview.id,
      startedAt,
      createdAt,
      text,
      attachments,
      engine: draftEngine,
      model: draftModel,
      effort: draftEffort,
    });
    setOptimisticActive(detail);
    setOptimisticLaunch(null);
    startingRef.current = false;
    setStarting(false);
    router.replace(`/${workspaceId}/agent?thread=${result.data.id}`, { scroll: false });
    return true;
  }

  if (!ready) {
    return (
      <div
        className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-bg p-6"
        data-testid="agent-harness-gate"
      >
        <div className="max-w-md rounded-xl border border-border bg-surface p-6">
          <div className="flex items-center gap-2 text-body font-semibold">
            <Bot size={16} /> {t("Agent needs a ready harness")}
          </div>
          <p className="mt-2 text-body leading-relaxed text-muted">
            {t("Install at least one harness on this computer and sign in to it or add your API. Open Settings → Harness to install it.")}
          </p>
          <ul className="mt-3 space-y-2">
            {engines.map((option) => (
              <li key={option.id} className="text-small leading-relaxed">
                <span translate="no" className="font-medium text-text">{option.label}</span>
                <span className="text-muted"> — {option.hint ? t(option.hint) : t("Available")}</span>
              </li>
            ))}
          </ul>
          <Link
            href={`/${workspaceId}/settings#agent`}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small mt-4 bg-accent font-medium text-white hover:bg-accent-hover"
          >
            <Settings2 size={13} /> {t("Open Settings")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="relative @container/agent-shell flex h-full min-h-0 w-full bg-surface">
      {!sidebarClosed && <ThreadSidebar onCollapse={() => setSidebarClosed(true)}
        workspaceId={workspaceId}
        viewer={viewer}
        threads={mergedThreads}
        hasMoreThreads={hasMoreThreads}
        projects={projects}
        engines={[...engines, ...notSetUp]}
        activeEngine={displayedActive?.engine ?? draftEngine}
        activeId={displayedActive?.id}
        runningThreadIds={runningThreadIds}
        myAgent={myAgent}
        rowStates={rowStates}
        onNavigate={() => {
          setDrawer(false);
          clearOptimistic();
        }}
      />}

      {/* Narrow windows drop the docked sidebar; the panel button in each header opens
          this copy of it instead so conversations stay reachable. */}
      {drawer && (
        <div className="absolute inset-0 z-30 flex @[640px]:hidden">
          <button
            type="button"
            aria-label={t("Close conversations")}
            onClick={() => setDrawer(false)}
            className="absolute inset-0 bg-black/15"
          />
          <div className="relative flex h-full shadow-lg">
            <ThreadSidebar
              workspaceId={workspaceId}
              viewer={viewer}
              threads={mergedThreads}
              hasMoreThreads={hasMoreThreads}
              projects={projects}
              engines={[...engines, ...notSetUp]}
              activeEngine={displayedActive?.engine ?? draftEngine}
              activeId={displayedActive?.id}
              runningThreadIds={runningThreadIds}
              myAgent={myAgent}
              rowStates={rowStates}
              variant="drawer"
              onNavigate={() => {
                setDrawer(false);
                clearOptimistic();
              }}
            />
          </div>
        </div>
      )}

      <section className="@container tacos-paper-sheet flex min-w-0 flex-1 flex-col overflow-hidden" aria-label={t("My agent")}>
        {displayedActive ? (
          // Keyed by thread so switching conversations starts from that thread's own state
          // instead of carrying the previous one's messages across.
          // New chat leaves the open thread. Start on the empty composer creates a new session id.
          <Conversation
            key={displayedActive.id}
            workspaceId={workspaceId}
            viewerId={viewerId}
            viewer={viewer}
            active={displayedActive}
            initialPending={optimisticFirstTurn?.threadId === displayedActive.id ? optimisticFirstTurn : null}
            activeProjectBriefTokens={active ? activeProjectBriefTokens : 0}
            activeLatestUsage={active ? activeLatestUsage : null}
            projects={projects}
            pages={pages}
            issues={issues}
            artifacts={artifacts}
            memories={memories}
            myAgent={myAgent}
            options={options}
            modelsByEngine={modelsByEngine}
            skills={skills}
            onRefreshSkills={refreshSkills}
            onSkillsMenuOpen={refreshSkillsIfStale}
            codexDefault={codexDefault}
            defaultEngine={defaultEngine}
            codexReady={codexReady}
            view={active ? activeView : null}
            engines={[...engines, ...notSetUp]}
            agentEngine={myAgent.engine}
            serverMode={serverMode}
            sidebarClosed={sidebarClosed}
            inspectorOpen={inspectorOpen}
            onToggleInspector={toggleInspector}
            onCloseInspector={() => setInspectorPref(false)}
            onShowSidebar={() => setSidebarClosed(false)}
            onOpenSidebar={() => setDrawer(true)}
            onNew={() => {
              clearOptimistic();
              router.push(`/${workspaceId}/agent`);
            }}
          />
        ) : optimisticLaunch ? (
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-testid="agent-optimistic-launch">
            <header className={`relative flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-soft max-[600px]:h-auto max-[600px]:min-h-11 max-[600px]:py-2 ${HEADER_INSET}`}>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 text-small text-muted">
                {(() => {
                  const launchProject = projects.find((entry) => entry.id === optimisticLaunch.projectId);
                  return launchProject ? (
                    <>
                      <span className="hidden shrink-0 items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-small font-medium text-muted @[420px]:inline-flex">
                        <ProjectIcon color={launchProject.color} icon={launchProject.icon} size={13} />
                        <span className="max-w-[130px] truncate">{launchProject.name}</span>
                      </span>
                      <span className="hidden text-border-strong @[420px]:inline" aria-hidden>/</span>
                    </>
                  ) : null;
                })()}
                <span className="inline-flex shrink-0 items-center">
                  <AssigneeAvatar displayName={viewer?.displayName || t("You")} avatar={viewer?.avatar ?? null} size={18} />
                </span>
                <h1 className="min-w-0 truncate text-body font-semibold text-text">
                  {optimisticLaunch.title || t(optimisticLaunch.temporary ? "Temporary chat" : "New chat")}
                </h1>
              </div>
              {optimisticLaunch.temporary && (
                <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-elevated px-2 text-caption font-medium text-text">
                  <EyeOff size={12} aria-hidden />
                  <span>{t("Temporary")}</span>
                </span>
              )}
            </header>
            <div className="tacos-fade-top min-h-0 flex-1 overflow-y-auto">
              <div className="px-[clamp(16px,4cqw,32px)]">
                <div className="mx-auto flex w-full max-w-[640px] flex-col gap-6 pb-8 pt-6 max-[600px]:gap-3 max-[600px]:pb-4 max-[600px]:pt-3.5">
                  <div className="flex flex-col items-end gap-1">
                    <UserMessageBody
                      content={messageWithAttachments(optimisticLaunch.text, optimisticLaunch.attachments)}
                      bubbleClass="max-w-[85%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl rounded-br-md bg-elevated px-3.5 py-2.5 text-prose leading-[1.6]"
                    />
                  </div>
                  <div className="min-w-0 text-prose leading-[1.65]">
                    <TurnStatus startedAt={optimisticLaunch.startedAt} />
                  </div>
                </div>
              </div>
            </div>
            <div className="shrink-0 px-[clamp(16px,4cqw,32px)] pb-4 pt-1 max-[600px]:px-3 max-[600px]:pb-2.5 max-[600px]:pt-1">
              <div className="mx-auto w-full max-w-[640px]">
                <Composer
                  workspaceId={workspaceId}
                  value=""
                  onChange={() => {}}
                  busy
                  onSubmit={() => {}}
                  placeholder={t("Message My agent")}
                  skills={[]}
                  engine={optimisticLaunch.engine}
                  temporary={optimisticLaunch.temporary}
                  actions={
                    <>
                      <PermissionModeChip value={optimisticLaunch.approval} onChange={() => {}} disabled />
                      <div data-agent-composer-project className="min-w-0 max-[600px]:flex-1">
                        <ProjectChip projects={projects} value={optimisticLaunch.projectId} onChange={() => {}} disabled />
                      </div>
                    </>
                  }
                  rightActions={
                    <ChatHarnessChip
                      workspaceId={workspaceId}
                      engines={[...engines, ...notSetUp]}
                      agentEngine={myAgent.engine}
                      value={optimisticLaunch.engine}
                      onEngine={() => {}}
                      models={modelsByEngine[optimisticLaunch.engine] ?? []}
                      defaultModel={modelPref(optimisticLaunch.engine).model}
                      model={optimisticLaunch.model}
                      effort={optimisticLaunch.effort}
                      onModel={() => {}}
                      disabled
                      serverMode={serverMode}
                      align="right"
                    />
                  }
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="relative flex h-12 shrink-0 items-center justify-between gap-2 px-4 max-[600px]:h-11 max-[600px]:px-3">
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDrawer(true)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]/agent-shell:hidden max-[600px]:h-9 max-[600px]:w-9"
                  title={t("Conversations")}
                  aria-label={t("Conversations")}
                >
                  <PanelLeft size={15} className="max-[600px]:hidden" />
                  <List size={15} className="hidden max-[600px]:block" />
                </button>
                {sidebarClosed && (
                  <button
                    type="button"
                    onClick={() => setSidebarClosed(false)}
                    data-testid="my-agent-sidebar-expand"
                    className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]/agent-shell:flex"
                    title={t("Show conversations")}
                    aria-label={t("Show conversations")}
                  >
                    <PanelLeft size={15} />
                  </button>
                )}
                <h1 className="truncate text-small font-medium text-faint">{t(draftTemporary ? "Temporary chat" : "New chat")}</h1>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {draftEngine !== "api" && !myAgent.online && (
                  <span
                    className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border-soft bg-surface px-2 text-caption text-muted"
                    title={myAgent.device ? t("Your {device} is offline", { device: t(myAgent.device) }) : t("Runner offline")}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-[#e6922c]" aria-hidden />
                    <span>{t("Runner offline")}</span>
                  </span>
                )}
                <TemporaryToggle value={draftTemporary} onChange={setDraftTemporary} disabled={starting} />
              </div>
            </header>
            <StartComposer
              projects={projects}
              engines={[...engines, ...notSetUp]}
              agentEngine={myAgent.engine}
              models={modelsByEngine[draftEngine] ?? []}
              defaultModel={modelPref(draftEngine).model}
              skills={skills}
              onSkillsMenuOpen={refreshSkillsIfStale}
              projectId={draftProject}
              engine={draftEngine}
              model={draftModel}
              effort={draftEffort}
              approval={draftApproval}
              temporary={draftTemporary}
              openSuggestions={openSuggestions}
              busy={starting}
              error={startError}
              onModel={(model, effort) => {
                draftOverridden.current = true;
                setDraftModel(model);
                setDraftEffort(effort);
              }}
              onProject={(projectId) => {
                setDraftProject(projectId);
                rememberPrefs({ project: projectId });
              }}
              onApproval={(next) => {
                setDraftApproval(next);
                rememberPrefs({ approval: next });
              }}
              onLocalCommand={handleStartLocalCommand}
              onEngine={chooseEngine}
              workspaceId={workspaceId}
              serverMode={serverMode}
              onStart={start}
            />
          </div>
        )}
      </section>
      <MyAgentSettingsDialog workspaceId={workspaceId} engines={[...engines, ...notSetUp]} />
    </div>
  );
}


function Conversation({
  workspaceId,
  viewerId,
  viewer,
  active: initialActive,
  initialPending = null,
  activeProjectBriefTokens = 0,
  activeLatestUsage = null,
  projects,
  pages = [],
  issues = [],
  artifacts = [],
  memories = [],
  myAgent,
  modelsByEngine,
  skills,
  onRefreshSkills,
  onSkillsMenuOpen,
  codexDefault,
  defaultEngine,
  sidebarClosed = false,
  inspectorOpen = false,
  onToggleInspector,
  onCloseInspector,
  onShowSidebar,
  onOpenSidebar,
  onNew,
  view,
  engines,
  agentEngine,
  serverMode = false,
}: {
  workspaceId: string;
  viewerId: string;
  viewer?: SidebarViewer;
  active: AgentThreadDetail;
  initialPending?: OptimisticFirstTurn | null;
  activeProjectBriefTokens?: number;
  activeLatestUsage?: LatestThreadUsage | null;
  /** design-final p04/02–04: what this conversation is (a task run, a proactive check, a chat). */
  view: MyAgentThreadView | null;
  /** Every harness for the chip's menu, ready or not. */
  engines: AgentHarnessOption[];
  agentEngine: string;
  serverMode?: boolean;
  projects: ProjectOption[];
  pages?: InspectorPageRef[];
  issues?: IssueRefEntry[];
  artifacts?: ArtifactRefEntry[];
  memories?: InspectorMemoryItem[];
  myAgent: MyAgentHeader;
  options: AgentHarnessOption[];
  modelsByEngine: ModelsByEngine;
  skills: AgentSkill[];
  onRefreshSkills?: (force?: boolean) => void;
  onSkillsMenuOpen?: () => void;
  codexDefault: { model: string; effort: string };
  defaultEngine: AgentEngineId;
  codexReady: boolean;
  sidebarClosed?: boolean;
  inspectorOpen?: boolean;
  onToggleInspector?: () => void;
  onCloseInspector?: () => void;
  onShowSidebar?: () => void;
  onOpenSidebar: () => void;
  onNew: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [sharedSnapshot, setSharedSnapshot] = useState<AgentThreadDetail | null>(null);
  const [sharedUnavailable, setSharedUnavailable] = useState(false);
  const active = sharedSnapshot && sharedSnapshot.updatedAt >= initialActive.updatedAt
    ? {
        ...initialActive,
        title: sharedSnapshot.title || initialActive.title,
        messageCount: sharedSnapshot.messageCount,
        messages: sharedSnapshot.messages,
        historyCursor: sharedSnapshot.historyCursor,
        turnUserId: sharedSnapshot.turnUserId,
        turnUserName: sharedSnapshot.turnUserName,
        contextChars: sharedSnapshot.contextChars,
        contextSummaryTokens: sharedSnapshot.contextSummaryTokens,
      }
    : initialActive;
  const initialRunningTurn = useMemo(() => getActiveThreadTurn(initialActive.id), [initialActive.id]);
  const preSeeded = Boolean(!initialRunningTurn && initialPending && active.messages.length === 0);
  const [{messages,historyCursor,restore:historyRestore},setHistory] = useState(()=>{
    const base = toUi(active);
    if (initialRunningTurn) {
      return {
        messages: reconcileMessagesForRunningTurn(base, initialRunningTurn),
        historyCursor: active.historyCursor ?? null,
        restore: null as { beforeHeight: number } | null,
      };
    }
    if (initialPending && base.length === 0) {
      return {
        messages: [
          {
            id: `local-${initialPending.startedAt}`,
            role: "user" as const,
            content: messageWithAttachments(initialPending.text, initialPending.attachments),
            createdAt: initialPending.createdAt,
            steps: [],
          },
        ],
        historyCursor: active.historyCursor ?? null,
        restore: null as { beforeHeight: number } | null,
      };
    }
    return { messages: base, historyCursor: active.historyCursor ?? null, restore: null as { beforeHeight: number } | null };
  });
  const setMessages=useCallback((update:UiMessage[]|((previous:UiMessage[])=>UiMessage[]))=>setHistory(previous=>({...previous,messages:typeof update==="function"?update(previous.messages):update})),[]);
  const initialLiveMessage = useMemo<UiMessage | null>(
    () =>
      initialRunningTurn
        ? initialRunningTurn.liveMessage
        : preSeeded && initialPending
          ? {
              id: `streaming-${initialPending.startedAt}`,
              role: "assistant",
              content: "",
              startedAt: initialPending.startedAt,
              engine: initialPending.engine,
              steps: [],
            }
          : null,
    // Seeded once on mount from either an in-flight store turn or the optimistic first turn
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [liveMessage,setLiveMessage]=useState<UiMessage|null>(initialLiveMessage);
  const liveMessageRef=useRef<UiMessage|null>(initialLiveMessage);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const loadHistory=async()=>{if(!historyCursor||loadingHistory)return;setLoadingHistory(true);const beforeHeight=chatScroll.current?.scrollHeight??0,firstId=messages[0]?.id;setFollow(false);try{const result=await loadAgentHistoryAction(workspaceId,active.id,historyCursor);if(!result.ok){setError(result.error);return;}setHistory(previous=>{if(previous.historyCursor!==historyCursor||previous.messages[0]?.id!==firstId)return previous;const ids=new Set(previous.messages.map(row=>row.id));return {messages:[...toUi(result.data).filter(row=>!ids.has(row.id)),...previous.messages],historyCursor:result.data.historyCursor??null,restore:{beforeHeight}};});}catch(error){setError(error instanceof Error?error.message:"Could not load messages. Retry.");}finally{setLoadingHistory(false);}};
  const { confirm, toast, scope } = useUI();
  const settingsHref = useMyAgentSettingsHref();
  const [follow,setFollow]=useState(true);
  const chatScroll=useRef<HTMLDivElement>(null);
  const smoothScrollingRef = useRef(false);
  const smoothTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (smoothTimerRef.current) clearTimeout(smoothTimerRef.current); }, []);
  const scrollToLatest = useCallback(() => {
    setFollow(true);
    const scroller = chatScroll.current;
    if (!scroller) return;
    smoothScrollingRef.current = true;
    if (smoothTimerRef.current) clearTimeout(smoothTimerRef.current);
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    smoothTimerRef.current = setTimeout(() => {
      smoothScrollingRef.current = false;
    }, 650);
  }, []);
  useEffect(()=>{if(!historyRestore)return;const frame=requestAnimationFrame(()=>{if(chatScroll.current)chatScroll.current.scrollTop+=chatScroll.current.scrollHeight-historyRestore.beforeHeight;});return()=>cancelAnimationFrame(frame);},[historyRestore]);
  const [input, setInput] = useDraft("agent", active.id, "");
  const [busy, setBusy] = useState(Boolean(initialRunningTurn) || preSeeded);
  const busyRef = useRef(Boolean(initialRunningTurn) || preSeeded);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // Messages sent while a turn runs wait here and go out one by one once it ends, as in Codex.
  const [queued, setQueued] = useState<{ key: number; text: string; attachments: AgentAttachment[] }[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  // H-COLLAB-13: a live refresh brings new server messages (another member's turn).
  // Take them when no turn of ours is running; a running turn owns the list, and a
  // snapshot from during that turn is stale for good, so it counts as seen. A reply is
  // filled in on its existing row, so the key has to change with the row's content.
  const serverKey = active.messages;
  const [seenKey, setSeenKey] = useState(serverKey);
  if (serverKey !== seenKey) {
    setSeenKey(serverKey);
    if (!busy) setHistory(previous=>{const refreshed=toUi(active),ids=new Set(refreshed.map(row=>row.id)),overlap=previous.messages.findIndex(row=>row.id===refreshed[0]?.id);return overlap<0?{messages:refreshed,historyCursor:active.historyCursor??null,restore:null}:{messages:[...previous.messages.slice(0,overlap).filter(row=>!ids.has(row.id)),...refreshed],historyCursor:previous.historyCursor,restore:null};});
  }
  // Harness is a turn preference on this session. Fall back to defaultEngine if saved engine is unavailable.
  const [engine, setEngine] = useState<AgentEngineId>(() => {
    const saved = (AGENT_ENGINE_IDS as readonly string[]).includes(active.engine) ? (active.engine as AgentEngineId) : null;
    if (saved && engines.some((entry) => entry.id === saved && entry.available)) return saved;
    return defaultEngine;
  });
  const modelPref = (id: AgentEngineId, savedModel = "", savedEffort = "") =>
    modelPrefFor(
      modelsByEngine[id] ?? [],
      id === "codex" ? codexDefault : id === "api" ? { model: modelsByEngine.api?.[0]?.slug ?? "", effort: "" } : { model: "", effort: "" },
      savedModel,
      savedEffort
    );
  const [model, setModel] = useState(() => modelPref(engine, active.model, active.effort).model);
  const [effort, setEffort] = useState(() => modelPref(engine, active.model, active.effort).effort);

  const choiceGeneration = useRef(0);

  // H11: the next reply comes from another harness than the last one until a turn runs on it.
  const lastReplyEngine = [...messages].reverse().find((row) => row.role === "assistant" && row.engine)?.engine ?? null;
  const switchPending = Boolean(lastReplyEngine && lastReplyEngine !== engine);
  const [switchPreview, setSwitchPreview] = useState<{ engine: string; answering: string; resumed: boolean; missed: number } | null>(null);
  const preview = switchPreview?.engine === engine ? switchPreview : null;
  // With the runner away the built-in API agent answers; no divider when it answered last too.
  const answering = preview?.answering ?? engine;
  useEffect(() => {
    if (!switchPending) return;
    let live = true;
    void previewHarnessSwitchAction(workspaceId, active.id, engine).then((result) => {
      if (live && result.ok) setSwitchPreview({ engine, ...result.data });
    });
    return () => {
      live = false;
    };
  }, [switchPending, workspaceId, active.id, engine, messages.length]);

  // Harness is a turn pref on this session. Persist last-used. Do not open a new thread.
  async function chooseEngine(next: AgentHarnessId) {
    if (next === engine) return;
    const generation = ++choiceGeneration.current;
    const before = { engine, model, effort };
    const pref = modelPref(next);
    setEngine(next);
    setModel(pref.model);
    setEffort(pref.effort);
    rememberHarness(next);
    const result = await setAgentThreadEngineAction(workspaceId, active.id, next);
    if (!result.ok && generation === choiceGeneration.current) {
      setEngine(before.engine);
      setModel(before.model);
      setEffort(before.effort);
      setError(result.error);
    }
  }

  // H-P3-18: model change keeps this session. It does not create a thread.
  async function changeModel(nextModel: string, nextEffort: string) {
    const generation = ++choiceGeneration.current;
    const before = { model, effort };
    setModel(nextModel);
    setEffort(nextEffort);
    const result = await setAgentThreadModelAction(workspaceId, active.id, nextModel, nextEffort);
    if (!result.ok && generation === choiceGeneration.current) {
      setModel(before.model);
      setEffort(before.effort);
      setError(result.error);
    }
  }

  const [approvals, setApprovals] = useState<AgentApprovalCard[]>(() => initialRunningTurn?.approvals ?? []);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const approvalInFlight = useRef(new Set<string>());
  const approval = approvals[0] ?? null;
  const [error, setError] = useState<string | null>(null);
  const [forkBusy, setForkBusy] = useState<string | null>(null);
  const turnTaken =
    active.visibility === "shared" && Boolean(active.turnUserId) && active.turnUserId !== viewerId;
  const bottom = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const pendingSent = useRef(false);
  const syncNowRef = useRef<((force?: boolean) => Promise<void>) | null>(null);
  const onRefreshSkillsRef = useRef(onRefreshSkills);
  useEffect(() => {
    onRefreshSkillsRef.current = onRefreshSkills;
  }, [onRefreshSkills]);
  const refreshedSkillStepKeysRef = useRef(new Set<string>());

  useEffect(() => {
    const shared = initialActive.visibility === "shared";
    let revision = JSON.stringify([initialActive.updatedAt, initialActive.turnUserId]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | null = null;
    let stopped = false;
    const poll = async (force = false) => {
      if (stopped || (request && !force) || (!force && document.hidden)) return;
      if (busyRef.current || getActiveThreadTurn(initialActive.id)) {
        if (shared) timer = setTimeout(() => void poll(false), SHARED_TURN_POLL_MS);
        return;
      }
      if (force && request) {
        request.abort();
        request = null;
      }
      const current = new AbortController();
      request = current;
      const timeout = setTimeout(() => current.abort(), 10_000);
      try {
        const query = force ? "" : `?since=${encodeURIComponent(revision)}`;
        const response = await fetch(`/api/internal/${workspaceId}/agent/threads/${initialActive.id}/sync${query}`,
          { signal: current.signal, cache: "no-store" });
        if (current.signal.aborted || stopped) return;
        if (response.status === 404 || response.status === 403) {
          setSharedUnavailable(true);
          stopped = true;
          return;
        }
        if (!response.ok) return;
        const data = await response.json() as { revision?: string; detail?: AgentThreadDetail };
        if (!current.signal.aborted && !stopped && typeof data.revision === "string") {
          revision = data.revision;
          if (data.detail?.id === initialActive.id && !busyRef.current && !getActiveThreadTurn(initialActive.id)) {
            setSharedSnapshot(data.detail);
          }
        }
      } catch { /* Retry in the foreground; keep the last confirmed messages and lock. */ }
      finally {
        clearTimeout(timeout);
        if (request === current) request = null;
        if (shared && !stopped && !document.hidden) timer = setTimeout(() => void poll(false), SHARED_TURN_POLL_MS);
      }
    };
    syncNowRef.current = poll;
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.hidden) request?.abort();
      else if (!request) void poll(false);
    };
    if (shared) timer = setTimeout(() => void poll(false), SHARED_TURN_POLL_MS);
    const onLive = (event: Event) => {
      const domains = (event as CustomEvent<{ domains?: string[] | null }>).detail?.domains;
      if (domains && !domains.includes("threads") && !domains.includes("permissions")) return;
      if (request || document.hidden) return;
      clearTimeout(timer);
      void poll(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(LIVE_EVENT, onLive);
    return () => {
      stopped = true;
      if (syncNowRef.current === poll) syncNowRef.current = null;
      clearTimeout(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(LIVE_EVENT, onLive);
    };
  // The thread mount seeds the revision. Router data refreshes must not restart polling.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialActive.id, initialActive.visibility, workspaceId]);

  const followRef = useRef(follow);
  const lastScrollTopRef = useRef(0);
  useEffect(() => { followRef.current = follow; }, [follow]);
  useEffect(() => {
    if (!followRef.current) return;
    const scroller = chatScroll.current;
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
      lastScrollTopRef.current = scroller.scrollTop;
    } else {
      bottom.current?.scrollIntoView({ block: "end" });
    }
  }, [messages, liveMessage, approval]);

  // Adaptive 60fps smooth streamer: smooths out runner RTT bursts (40-150ms chunks) into a steady
  // glide while snapping immediately on step transitions, tab re-entry, and turn completion.
  const displayedLenRef = useRef(initialLiveMessage?.content.length ?? 0);
  const smoothFrameRef = useRef(0);
  const smoothLastTsRef = useRef(0);

  const safeSliceText = (full: string, targetLen: number): string => {
    if (targetLen >= full.length) return full;
    let end = Math.max(0, Math.floor(targetLen));
    // Never slice between a UTF-16 surrogate pair (emoji / rare CJK).
    const code = full.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff && end < full.length) end += 1;
    return full.slice(0, end);
  };

  const publishLiveSlice = (full: UiMessage, len: number) => {
    if (len >= full.content.length) {
      displayedLenRef.current = full.content.length;
      setLiveMessage(full);
      return;
    }
    displayedLenRef.current = len;
    setLiveMessage({
      ...full,
      content: safeSliceText(full.content, len),
    });
  };

  const pumpSmoothStream = (now: number) => {
    smoothFrameRef.current = 0;
    const full = liveMessageRef.current;
    if (!full) return;
    const total = full.content.length;
    if (displayedLenRef.current >= total) return;
    const dt = smoothLastTsRef.current ? Math.min(48, Math.max(8, now - smoothLastTsRef.current)) : 16;
    smoothLastTsRef.current = now;
    const backlog = total - displayedLenRef.current;
    const advance =
      backlog > 180
        ? Math.ceil(backlog * 0.32)
        : backlog > 36
          ? Math.max(2, Math.ceil(backlog * 0.16))
          : Math.max(1, Math.round(dt * 0.125));
    const nextLen = Math.min(total, displayedLenRef.current + advance);
    publishLiveSlice(full, nextLen);
    if (nextLen < total) {
      smoothFrameRef.current = requestAnimationFrame(pumpSmoothStream);
    } else {
      smoothLastTsRef.current = 0;
    }
  };

  const forkAt=useCallback(async(messageId: string) => {
    if (forkBusy) return;
    setForkBusy(messageId);
    setError(null);
    try {
      const result = await forkAgentThreadFromMessageAction(workspaceId, active.id, messageId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.push(`/${workspaceId}/agent?thread=${result.data.id}`);
      router.refresh();
    } finally {
      setForkBusy(null);
    }
  },[forkBusy,workspaceId,active.id,router]);
  const editMessage=useCallback((text:string)=>{setInput(text);box.current?.focus();},[setInput]);

  function send(text: string, attachments: AgentAttachment[] = [], seeded?: { startedAt: number }) {
    const message = text.trim();
    if ((!message && attachments.length === 0) || getActiveThreadTurn(active.id) || turnTaken || sharedUnavailable) return;
    setFollow(true);
    setInput((current) => (current.trim() === message ? "" : current));
    setError(null);
    setQueuePaused(false);
    setApprovals([]);
    busyRef.current = true;
    setBusy(true);
    const startedAt = seeded?.startedAt ?? Date.now();
    // Record the last persisted DB message ID before this turn starts so re-entry across
    // tabs or threads can reconcile in-flight server rows cleanly regardless of clock skew.
    const baselineLastMessageId =
      [...messagesRef.current]
        .reverse()
        .find((item) => !item.id.startsWith("local-") && !item.id.startsWith("streaming-"))?.id ?? null;

    const started = startThreadTurn({
      workspaceId,
      scope,
      threadId: active.id,
      engine,
      model,
      effort,
      text: message,
      attachments,
      startedAt,
      baselineLastMessageId,
    });
    if (!started) return;
    displayedLenRef.current = 0;
    liveMessageRef.current = started.liveMessage;
    setLiveMessage(started.liveMessage);
    setMessages((prev) => reconcileMessagesForRunningTurn(prev, started));
  }

  function submit(text: string, attachments: AgentAttachment[]) {
    if (!busyRef.current && !getActiveThreadTurn(active.id)) return void send(text, attachments);
    setQueued((list) => [...list, { key: Date.now() + Math.random(), text: text.trim(), attachments }]);
    setInput("");
    return true;
  }
  // The next queued message goes out when a turn ends well. A stopped or failed turn pauses
  // the queue so nothing runs on top of a result nobody has looked at.
  useEffect(() => {
    if (busy || busyRef.current || getActiveThreadTurn(active.id) || turnTaken || queuePaused || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    send(next.text, next.attachments);
    // send is recreated each render; the queue and busy flags decide when to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, queued, turnTaken, queuePaused, active.id]);

  // A conversation created from the empty-state composer hands its first message directly
  // via `initialPending` (zero-stutter handoff), with sessionStorage kept as a fallback.
  // Declared BEFORE the store-subscription effect so the turn is already registered when
  // the subscription effect reconciles on mount.
  useEffect(() => {
    if (pendingSent.current) return;
    pendingSent.current = true;
    if (getActiveThreadTurn(active.id)) return;
    if (initialPending && (initialPending.text.trim() || initialPending.attachments.length)) {
      send(initialPending.text, initialPending.attachments, { startedAt: initialPending.startedAt });
      return;
    }
    const key = `tacos:agent:pending:${active.id}`;
    let pendingText = "";
    let pendingAttachments: AgentAttachment[] = [];
    try {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        sessionStorage.removeItem(key);
        try {
          const parsed = JSON.parse(raw) as { text?: string; attachments?: AgentAttachment[] };
          if (parsed && typeof parsed === "object" && ("text" in parsed || "attachments" in parsed)) {
            pendingText = typeof parsed.text === "string" ? parsed.text : "";
            pendingAttachments = Array.isArray(parsed.attachments) ? parsed.attachments : [];
          } else {
            pendingText = raw;
          }
        } catch {
          pendingText = raw;
        }
      }
    } catch {
      /* no storage — nothing to pre-send */
    }
    if (pendingText.trim() || pendingAttachments.length) send(pendingText, pendingAttachments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to the module-level turn store so switching tabs (React <Activity> hide/reveal)
  // or switching conversations in the sidebar NEVER aborts an in-flight turn and always
  // reconciles live or completed state cleanly upon return.
  useEffect(() => {
    let alive = true;
    const threadId = active.id;
    const syncFromStore = (immediateSnap: boolean) => {
      if (!alive) return;
      const current = getActiveThreadTurn(threadId);
      if (current) {
        busyRef.current = true;
        setBusy(true);
        setApprovals(current.approvals);
        setHistory((previous) => ({
          ...previous,
          messages: reconcileMessagesForRunningTurn(previous.messages, current),
        }));
        const prevLive = liveMessageRef.current;
        const stepsChanged = !prevLive || prevLive.steps !== current.liveMessage.steps;
        if (stepsChanged) {
          let shouldRefreshSkills = false;
          for (const step of current.liveMessage.steps) {
            if (isSkillResultStep(step) && !refreshedSkillStepKeysRef.current.has(step.key)) {
              refreshedSkillStepKeysRef.current.add(step.key);
              shouldRefreshSkills = true;
            }
          }
          if (shouldRefreshSkills) void onRefreshSkillsRef.current?.(false);
        }
        liveMessageRef.current = current.liveMessage;
        if (
          immediateSnap ||
          stepsChanged ||
          current.liveMessage.content.length <= displayedLenRef.current
        ) {
          cancelAnimationFrame(smoothFrameRef.current);
          smoothFrameRef.current = 0;
          smoothLastTsRef.current = 0;
          publishLiveSlice(current.liveMessage, current.liveMessage.content.length);
        } else if (!smoothFrameRef.current) {
          smoothLastTsRef.current = performance.now();
          smoothFrameRef.current = requestAnimationFrame(pumpSmoothStream);
        }
        return;
      }

      const completed = consumeCompletedThreadTurn(threadId);
      if (completed) {
        cancelAnimationFrame(smoothFrameRef.current);
        smoothFrameRef.current = 0;
        smoothLastTsRef.current = 0;
        liveMessageRef.current = null;
        displayedLenRef.current = 0;
        busyRef.current = false;
        setLiveMessage(null);
        setBusy(false);
        setApprovals([]);
        if (completed.assistantMessage) {
          const settled = completed.assistantMessage;
          setHistory((previous) => {
            const withUser = reconcileMessagesForRunningTurn(previous.messages, {
              startedAt: completed.startedAt,
              baselineLastMessageId: completed.baselineLastMessageId,
              userMessage: completed.userMessage,
              liveMessage: settled,
            });
            return {
              ...previous,
              messages: appendSettledAssistantOnce(
                withUser,
                settled,
                completed.baselineLastMessageId,
                completed.userMessage.content
              ),
            };
          });
        }
        if (completed.status === "error" && completed.error) {
          setError(completed.error);
          setQueuePaused(true);
        } else if (completed.status === "cancelled") {
          setError(null);
          setQueuePaused(true);
        } else {
          setError(null);
          setQueuePaused(false);
        }
        void syncNowRef.current?.(true);
        void onRefreshSkillsRef.current?.(false);
        router.refresh();
        if (completed.status === "done") box.current?.focus();
        return;
      }

      // Defensive recovery when returning via React <Activity> after a long background
      // completion whose handoff TTL already expired: never leave stale liveMessage/busy behind.
      if (liveMessageRef.current !== null || busyRef.current) {
        cancelAnimationFrame(smoothFrameRef.current);
        smoothFrameRef.current = 0;
        smoothLastTsRef.current = 0;
        liveMessageRef.current = null;
        displayedLenRef.current = 0;
        busyRef.current = false;
        setLiveMessage(null);
        setBusy(false);
        setApprovals([]);
        void syncNowRef.current?.(true);
        void onRefreshSkillsRef.current?.(false);
        router.refresh();
      }
    };

    syncFromStore(true);
    const unsubscribe = subscribeThreadTurn(threadId, () => syncFromStore(false));
    return () => {
      alive = false;
      unsubscribe();
      cancelAnimationFrame(smoothFrameRef.current);
      smoothFrameRef.current = 0;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.id]);

  async function answer(requestId: string, decision: "accept" | "decline" | "accept-turn") {
    if (approvalInFlight.current.has(requestId)) return;
    approvalInFlight.current.add(requestId);
    setApprovalBusy(true);
    try {
      const response = await fetch("/api/ai/chat/approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, threadId: active.id, requestId, decision }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        if (response.status === 404) {
          dismissThreadApproval(active.id, requestId);
          setApprovals((queue) => queue.filter((item) => item.requestId !== requestId));
        } else {
          setError(payload?.error ?? "Could not send the answer");
        }
        return;
      }
      dismissThreadApproval(active.id, requestId);
      setApprovals((queue) => queue.filter((item) => item.requestId !== requestId));
    } catch {
      setError("Could not send the answer");
    } finally {
      approvalInFlight.current.delete(requestId);
      setApprovalBusy(approvalInFlight.current.size > 0);
    }
  }

  // design-final p04/02: a task run is stopped, or given an instruction for its current turn.
  const [stopping, setStopping] = useState(false);
  const [steeringBusy, setSteeringBusy] = useState(false);
  const steeringRef = useRef(false);
  const steerable = view?.kind === "task" && !!view.run && (view.run.status === "running" || view.run.status === "queued");
  async function stopRun() {
    if (!view?.run || stopping) return;
    if (!(await confirm(t("Stop this run?"), { body: t("My agent stops where it is. Its work so far stays in this conversation."), action: t("Stop"), tone: "danger" }))) return;
    setStopping(true);
    try {
      const result = await stopAgentRunAction(workspaceId, view.run.id);
      if (!result.ok) setError(result.error);
      else router.refresh();
    } catch {
      setError("Could not stop the run. Retry.");
    } finally {
      setStopping(false);
    }
  }
  async function steer(text: string) {
    if (!view?.run || !text.trim() || steeringRef.current) return false;
    steeringRef.current = true;
    setSteeringBusy(true);
    try {
      const result = await addRunInstructionAction(workspaceId, view.run.id, text.trim());
      if (!result.ok) { setError(result.error); return false; }
      setError(null);
      setInput("");
      toast(t("Instruction added"));
      return true;
    } catch {
      setError("Could not send the instruction.");
      return false;
    } finally {
      steeringRef.current = false;
      setSteeringBusy(false);
    }
  }
  async function changeProject(projectId:string){const result=await setAgentThreadProjectAction(workspaceId,active.id,projectId);if(!result.ok)setError(result.error);else router.refresh();}
  const [approvalMode, setApprovalMode] = useState<AgentApproval>(active.approval);
  const [syncedApproval, setSyncedApproval] = useState<AgentApproval>(active.approval);
  if (active.approval !== syncedApproval) {
    setSyncedApproval(active.approval);
    setApprovalMode(active.approval);
  }
  async function changeApproval(next: AgentApproval) {
    if (next === approvalMode) return;
    const prev = approvalMode;
    setApprovalMode(next);
    const result = await setAgentThreadApprovalAction(workspaceId, active.id, next);
    if (!result.ok) {
      setApprovalMode(prev);
      setError(result.error);
    } else {
      router.refresh();
    }
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        box.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [threadTasks, setThreadTasks] = useState<ThreadTask[]>([]);
  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    void listThreadTasksAction(workspaceId, active.id)
      .then((res) => {
        if (!cancelled && res.ok) setThreadTasks(res.data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspaceId, active.id, busy]);

  const [pinned, setPinned] = useState(Boolean(active.pinnedAt));
  const [syncedPinned, setSyncedPinned] = useState(Boolean(active.pinnedAt));
  if (Boolean(active.pinnedAt) !== syncedPinned) {
    setSyncedPinned(Boolean(active.pinnedAt));
    setPinned(Boolean(active.pinnedAt));
  }
  const [pinBusy, setPinBusy] = useState(false);
  async function togglePinOngoing() {
    if (pinBusy) return;
    const next = !pinned;
    setPinBusy(true);
    setPinned(next);
    const result = await setAgentThreadPinnedAction(workspaceId, active.id, next);
    setPinBusy(false);
    if (!result.ok) {
      setPinned(!next);
      toast(t(result.error));
    } else {
      window.dispatchEvent(new CustomEvent("tacos:thread-changed", { detail: { id: active.id, thread: result.data } }));
      router.refresh();
    }
  }

  const allSteps = useMemo(
    () => [...messages.flatMap((m) => m.steps), ...(liveMessage?.steps ?? [])],
    [messages, liveMessage]
  );
  const activeProject = useMemo(
    () => projects.find((p) => p.id === active.projectId) ?? null,
    [projects, active.projectId]
  );
  const outputEntities = useMemo(
    () => extractThreadOutputs({ workspaceId, activeView: view, threadTasks, steps: allSteps, pages, t }),
    [workspaceId, view, threadTasks, allSteps, pages, t]
  );
  const outputCount = outputEntities.length;
  const knownModelWindow = useMemo(
    () => (modelsByEngine[engine] ?? []).find((entry) => entry.slug === model)?.contextWindow,
    [modelsByEngine, engine, model]
  );
  const contextBreakdown = useMemo(
    () =>
      buildContextBreakdown({
        t,
        engine,
        model,
        knownWindow: knownModelWindow,
        messages,
        liveMessage,
        totalMessageCount: active.messageCount,
        contextChars: active.contextChars,
        contextSummaryTokens: active.contextSummaryTokens ?? 0,
        instructionsTokens: myAgent.instructionsTokens ?? 0,
        projectCount: projects.length,
        activeProject,
        activeProjectBriefTokens: active.projectId === initialActive.projectId ? activeProjectBriefTokens : 0,
        focusTaskIdentifier: view?.kind === "task" ? view.identifier : null,
        temporary: active.temporary,
        memories,
        latestUsage: activeLatestUsage,
      }),
    [
      t,
      engine,
      model,
      knownModelWindow,
      messages,
      liveMessage,
      active.messageCount,
      active.contextChars,
      active.contextSummaryTokens,
      myAgent.instructionsTokens,
      projects.length,
      activeProject,
      active.projectId,
      initialActive.projectId,
      activeProjectBriefTokens,
      view,
      active.temporary,
      memories,
      activeLatestUsage,
    ]
  );
  const threadTitle =
    view?.kind === "task" && view.taskTitle
      ? view.taskTitle
      : view?.kind === "proactive"
        ? formatPersonalAutomationTitle(active.title, t) || t("Untitled conversation")
        : active.title || t("Untitled conversation");
  const isApi = engine === "api";
  const hostOnline = isApi || myAgent.online;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={`relative flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-soft max-[600px]:h-auto max-[600px]:min-h-11 max-[600px]:flex-wrap max-[600px]:py-2 ${HEADER_INSET}`}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-small text-muted">
          <button
            type="button"
            onClick={onOpenSidebar}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]/agent-shell:hidden max-[600px]:order-last max-[600px]:h-9 max-[600px]:w-9"
            title={t("Conversations")}
            aria-label={t("Conversations")}
          >
            <PanelLeft size={15} className="max-[600px]:hidden" />
            <List size={15} className="hidden max-[600px]:block" />
          </button>
          {sidebarClosed && onShowSidebar && (
            <button
              type="button"
              onClick={onShowSidebar}
              data-testid="my-agent-sidebar-expand"
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]/agent-shell:flex"
              title={t("Show conversations")}
              aria-label={t("Show conversations")}
            >
              <PanelLeft size={15} />
            </button>
          )}
          {activeProject && view?.kind !== "task" && (
            <>
              <Link
                href={`/${workspaceId}/projects/${activeProject.id}`}
                className="hidden shrink-0 items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-small font-medium text-muted transition-colors hover:bg-surface hover:text-text @[420px]:inline-flex"
              >
                <ProjectIcon color={activeProject.color} icon={activeProject.icon} size={13} />
                <span className="max-w-[130px] truncate">{activeProject.name}</span>
              </Link>
              <span className="hidden text-border-strong @[420px]:inline" aria-hidden>/</span>
            </>
          )}
          <span className="inline-flex shrink-0 items-center">
            {view?.kind === "proactive" || view?.kind === "peer_agent" ? (
              <AgentFace size={18} />
            ) : (
              <AssigneeAvatar
                displayName={viewer?.displayName || active.createdByName || t("You")}
                avatar={viewer?.avatar ?? null}
                size={18}
              />
            )}
          </span>
          <h1 className="min-w-0 truncate text-body font-semibold text-text max-[600px]:flex-1 max-[600px]:text-lead" title={threadTitle}>
            {threadTitle}
          </h1>
          {view?.kind === "peer_agent" && (
            <span className="ml-1.5 hidden shrink-0 items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-meta text-muted @[540px]:inline-flex" data-testid="peer-agent-badge">
              {t("Between agents · Work only")}
            </span>
          )}
          {view?.kind === "task" && view.identifier && (
            <Link href={`/${workspaceId}/issue/${view.identifier}`} data-testid="run-task-chip" className="ml-1.5 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[6px] border border-border px-2 text-meta tabular-nums text-muted hover:bg-elevated max-[600px]:hidden">
              {view.taskStatus && <StatusIcon status={view.taskStatus as Status} size={11} />}
              {view.identifier}
              {active.projectName && <span className="text-text">{active.projectName}</span>}
            </Link>
          )}
          {view?.kind === "task" && view.run && <RunState run={view.run} />}
          {view?.kind === "proactive" && (
            <span className="ml-1.5 hidden shrink-0 items-center gap-1 text-meta tabular-nums text-faint @[540px]:inline-flex" data-testid="proactive-state">
              {t("Read-only · Private")} · <span suppressHydrationWarning>{clock(view.run?.startedAt ?? active.createdAt)}</span>
            </span>
          )}
          {active.visibility === "shared" && <span className="inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap shrink-0 bg-elevated text-caption text-muted max-[600px]:hidden">{t("Shared conversations")}</span>}
          {!active.mine && <span className="shrink-0 text-faint max-[600px]:hidden">· {active.createdByName}</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {view?.kind === "task" && view.run && (view.run.status === "running" || view.run.status === "queued") && (
            <button
              type="button"
              data-testid="run-stop"
              disabled={stopping}
              onClick={() => void stopRun()}
              className="flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-50"
            >
              <Square size={12} aria-hidden /> {t(stopping ? "Stopping…" : "Stop")}
            </button>
          )}
          {view?.kind !== "task" && <ThreadGeneratedTasks key={active.id} workspaceId={workspaceId} threadId={active.id} busy={busy} />}
          {!hostOnline && (
            <span
              className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border-soft bg-surface px-2 text-caption text-muted"
              title={myAgent.device ? t("Your {device} is offline", { device: t(myAgent.device) }) : t("Runner offline")}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#e6922c]" aria-hidden />
              <span>{t("Runner offline")}</span>
            </span>
          )}
          {active.temporary && (
            <TemporaryToggle
              value={active.temporary}
              onChange={(next) => router.push(`/${workspaceId}/agent${next ? "?temporary=1" : ""}`)}
            />
          )}
          {!active.temporary && (
            <button
              type="button"
              disabled={pinBusy}
              onClick={() => void togglePinOngoing()}
              data-testid="my-agent-pin-ongoing"
              aria-label={t(pinned ? "Remove from Ongoing" : "Pin to Ongoing")}
              aria-pressed={pinned}
              title={t(pinned ? "Remove from Ongoing" : "Pin to Ongoing")}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-small transition-colors disabled:opacity-50 max-[600px]:h-9 max-[600px]:min-w-9 max-[600px]:justify-center ${
                pinned ? "bg-elevated font-medium text-text" : "text-muted hover:bg-elevated hover:text-text"
              }`}
            >
              <Pin size={12.5} aria-hidden />
              <span className="hidden @[420px]:inline">{t(pinned ? "Ongoing" : "Pin to Ongoing")}</span>
            </button>
          )}
          {onToggleInspector && (outputCount > 0 || inspectorOpen) && (
            <button
              type="button"
              onClick={onToggleInspector}
              data-testid="my-agent-inspector-toggle"
              title={t(inspectorOpen ? "Hide outputs" : "Show outputs")}
              aria-label={t(inspectorOpen ? "Hide outputs" : "Show outputs")}
              aria-pressed={inspectorOpen}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-small transition-colors max-[600px]:h-9 ${inspectorOpen ? "bg-elevated font-medium text-text" : "text-muted hover:bg-elevated hover:text-text"}`}
            >
              <PanelRight size={14} aria-hidden />
              <span>{t("Outputs")}</span>
            </button>
          )}
          <span className="inline-flex max-[600px]:[&_button]:h-9 max-[600px]:[&_button]:w-9 max-[600px]:[&_button]:rounded-lg">
            <ThreadMenu
              workspaceId={workspaceId}
              thread={active}
              projects={projects}
              headerItems={messages.length > 0 ? (close) => (
                <>
                  <MenuItem disabled={busy || forkBusy !== null} onSelect={() => { close(); void forkAt(messages[messages.length - 1].id); }}>
                    <GitBranch size={13} aria-hidden /> {t("Open a copy")}
                  </MenuItem>
                  <MenuSeparator />
                </>
              ) : undefined}
            />
          </span>
        </div>
      </header>

      <div className="relative @container flex min-h-0 flex-1">
      <div ref={chatScroll} onScroll={(e) => {
        const element = e.currentTarget;
        const scrolledUp = element.scrollTop < lastScrollTopRef.current - 4;
        lastScrollTopRef.current = element.scrollTop;
        const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
        if (atBottom) {
          smoothScrollingRef.current = false;
          setFollow(true);
        } else if (scrolledUp && !smoothScrollingRef.current) {
          setFollow(false);
        }
      }} className="tacos-fade-top min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="px-[clamp(16px,4cqw,32px)] @[540px]:pr-12">
        <div className="mx-auto flex w-full max-w-[640px] flex-col gap-6 pb-8 pt-6 max-[600px]:gap-3 max-[600px]:pb-4 max-[600px]:pt-3.5">
          {messages.length === 0 && (
            <div className="pt-16 text-center">
              <h1 className="tacos-zh-punct-center text-heading font-semibold text-text">
                {t("What should we work on?")}
              </h1>
              <p className="mx-auto mt-2.5 max-w-[52ch] text-body leading-relaxed text-muted">
                {active.projectId
                  ? t("Work in {project} — every change waits for your Allow.", { project: active.projectName })
                  : t("Ask about any project in this workspace, or have the agent draft a task for you.")}
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {WORK_SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => void send(t(suggestion))}
                    className="inline-flex min-h-[30px] items-center justify-center gap-1.5 rounded-lg border border-border bg-bg px-3 py-1 text-center text-small leading-snug text-text transition-colors hover:bg-active"
                  >
                    {t(suggestion)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {view?.kind === "peer_agent" && (
            <div
              data-testid="peer-agent-banner"
              className="flex items-start gap-2.5 rounded-xl border border-border-soft bg-surface px-3.5 py-2.5 text-small leading-relaxed text-muted"
            >
              <AgentFace size={20} />
              <div className="min-w-0 flex-1">
                <p className="m-0 text-text font-medium">
                  {view.peerName
                    ? t("Shared with {name} — you can watch live or reply directly", { name: view.peerName })
                    : t("Shared between both owners — you can watch live or reply directly")}
                </p>
                <p className="m-0 mt-0.5 text-small text-faint">
                  {view.peerAutoRounds && view.peerAutoRounds >= 3
                    ? t("The agents paused after 3 automatic replies. Reply directly below to continue.")
                    : t("This conversation discusses workspace work only and never includes personal memories.")}
                </p>
              </div>
            </div>
          )}

          {historyCursor&&<button disabled={loadingHistory} onClick={()=>void loadHistory()} className="text-small text-muted">{t(loadingHistory?"Loading…":"Load earlier messages")}</button>}
          <MessageList messages={messages} live={false} visibility={active.visibility} forkBusy={forkBusy} workspaceId={workspaceId} threadId={active.id} busy={busy} pages={pages} issues={issues} artifacts={artifacts} onFork={forkAt} onEdit={editMessage} onCopy={toast} onRefreshSkills={onRefreshSkills}
            system={historyCursor ? undefined : view?.kind === "task" && view.identifier
              ? <><User size={13} aria-hidden />{t("You assigned {task} to My agent", { task: view.identifier })} · <span suppressHydrationWarning className="tabular-nums">{clock(active.createdAt)}</span></>
              : view?.kind === "proactive" ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border-soft bg-surface py-1 pl-1.5 pr-2.5 text-meta text-muted">
                  <AgentFace size={16} />
                  <span>{messages[0]?.content || t("Initiated by My agent · Private")}</span>
                </span>
              ) : undefined}/>
          {switchPending && answering !== lastReplyEngine && !liveMessage && <PendingHarnessDivider engine={answering} model={model} preview={preview} />}
          {liveMessage&&<MessageList messages={[liveMessage]} live visibility={active.visibility} forkBusy={forkBusy} workspaceId={workspaceId} threadId={active.id} busy={busy} pages={pages} issues={issues} artifacts={artifacts} onFork={forkAt} onEdit={editMessage} onCopy={toast} onRefreshSkills={onRefreshSkills}/>}

          {view?.kind === "proactive" && <SuggestionCards workspaceId={workspaceId} suggestions={view.suggestions} />}
          {approval && (
            <ApprovalPanel
              key={approval.requestId}
              card={approval}
              queuedCount={approvals.length}
              busy={approvalBusy}
              onAnswer={(id, decision) => void answer(id, decision)}
            />
          )}
          <div ref={bottom} />
        </div>
        </div>
      </div>
      <AgentTurnScrubber
        scrollRef={chatScroll}
        messages={messages}
        liveMessage={liveMessage}
        threadTitle={active.title}
        onJump={() => setFollow(false)}
      />
      <button
        type="button"
        onClick={scrollToLatest}
        data-testid="jump-to-latest"
        aria-label={t("Jump to latest")}
        title={t("Jump to latest")}
        tabIndex={follow ? -1 : 0}
        className={`absolute bottom-3 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-bg/95 text-muted shadow-[0_2px_10px_rgba(13,13,13,0.10),0_1px_2px_rgba(13,13,13,0.06)] backdrop-blur-sm transition-[opacity,transform,color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-bg hover:text-text hover:shadow-[0_4px_14px_rgba(13,13,13,0.14)] active:scale-[0.93] max-[600px]:h-9 max-[600px]:w-9 ${
          follow ? "pointer-events-none translate-y-2 opacity-0" : "translate-y-0 opacity-100"
        }`}
      >
        <ArrowDown size={15} strokeWidth={2} aria-hidden />
      </button>
      </div>

      <div className="shrink-0 px-[clamp(16px,4cqw,32px)] pb-4 pt-1 max-[600px]:px-3 max-[600px]:pb-2.5 max-[600px]:pt-1">
        <div className="mx-auto w-full max-w-[640px]">
          {turnTaken && active.turnUserName && (
            <p className="mb-2 rounded-md border border-border bg-surface px-3 py-2 text-small text-text" data-testid="shared-turn-lock">
              {interpolate(t("{name} is using this conversation"), { name: active.turnUserName })}
            </p>
          )}
          {sharedUnavailable && <TurnError error={t("Conversation not found")} />}
          {error && !messages.at(-1)?.steps.some((step) => step.status === "error" && step.title === "Agent turn failed") && (
            <TurnError error={error} onDismiss={() => setError(null)} />
          )}
          {queued.length > 0 && (
            <div className="mb-2 flex flex-col gap-1" data-testid="queued-messages">
              {queued.map((item) => (
                <div key={item.key} className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-small">
                  <span className="shrink-0 text-faint">{t(queuePaused ? "Paused" : "Queued")}</span>
                  <span className="min-w-0 flex-1 truncate text-text">{messageWithAttachments(item.text, item.attachments)}</span>
                  {queuePaused && !busy && (
                    <button
                      className="shrink-0 text-muted hover:text-text"
                      onClick={() => {
                        setQueued((list) => list.filter((entry) => entry.key !== item.key));
                        setQueuePaused(false);
                        send(item.text, item.attachments);
                      }}
                    >
                      {t("Send now")}
                    </button>
                  )}
                  <button
                    className="shrink-0 text-muted hover:text-text"
                    onClick={() => {
                      setQueued((list) => list.filter((entry) => entry.key !== item.key));
                      setInput((current) => (current.trim() ? `${current}\n${item.text}` : item.text));
                      box.current?.focus();
                    }}
                  >
                    {t("Edit")}
                  </button>
                  <button
                    aria-label={t("Remove")}
                    className="shrink-0 text-faint hover:text-text"
                    onClick={() => setQueued((list) => list.filter((entry) => entry.key !== item.key))}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* Unified single-row composer: permissions, project, model, context gauge and send inside one frame */}
          <Composer
            workspaceId={workspaceId}
            value={input}
            onChange={setInput}
            onSubmit={steerable ? (text) => steer(text) : submit}
            queueWhileBusy={!turnTaken}
            busy={steerable ? steeringBusy : busy}
            submitDisabled={turnTaken || sharedUnavailable}
            onStop={() => { stopThreadTurn(active.id); }}
            placeholder={steerable ? t("Add an instruction to this run, e.g. “Also test revoked keys”") : t("Message My agent")}
            inputRef={box}
            onNew={onNew}
            canFork={messages.length > 0}
            onLocalCommand={steerable ? undefined : (cmd) => {
              switch (cmd) {
                case "new":
                case "clear":
                  onNew();
                  return true;
                case "temporary":
                  router.push(`/${workspaceId}/agent${active.temporary ? "" : "?temporary=1"}`);
                  return true;
                case "fork": {
                  const lastMsg = messages.at(-1);
                  if (lastMsg && !busy && !forkBusy) void forkAt(lastMsg.id);
                  return true;
                }
                case "context":
                  onToggleInspector?.();
                  return true;
                case "settings":
                  router.push(settingsHref(workspaceId, "general"), { scroll: false });
                  return true;
                default:
                  return false;
              }
            }}
            skills={!steerable ? skills : []}
            onSkillsMenuOpen={onSkillsMenuOpen}
            engine={!steerable ? engine : undefined}
            temporary={active.temporary}
            uploadsDisabled={steerable}
            actions={steerable ? (
              <span className="px-1 text-meta text-faint" data-testid="composer-footer">{t("Added to the current turn")}</span>
            ) : (
              <>
                {active.mine && (
                  <PermissionModeChip
                    value={approvalMode}
                    onChange={(next) => void changeApproval(next)}
                    disabled={busy}
                  />
                )}
                <div data-agent-composer-project className="min-w-0 max-[600px]:flex-1">
                  {active.mine ? (
                    <ProjectChip projects={projects} value={active.projectId} onChange={(projectId) => void changeProject(projectId)} disabled={busy} />
                  ) : (
                    <span className="flex min-w-0 items-center gap-1.5 px-1 text-small text-muted">
                      <Folder size={13} className="shrink-0" />
                      <span className="max-w-[150px] truncate max-[600px]:max-w-full">{active.projectName || t("No project")}</span>
                    </span>
                  )}
                </div>
              </>
            )}
            rightActions={steerable ? undefined : (
              <>
                <div className="min-w-0">
                  <ChatHarnessChip
                    workspaceId={workspaceId}
                    engines={engines}
                    agentEngine={agentEngine}
                    value={engine}
                    onEngine={(next) => void chooseEngine(next)}
                    models={modelsByEngine[engine] ?? []}
                    defaultModel={modelPref(engine).model}
                    model={model}
                    effort={effort}
                    onModel={(nextModel, nextEffort) => void changeModel(nextModel, nextEffort)}
                    disabled={!active.mine}
                    serverMode={serverMode}
                    align="right"
                  />
                </div>
                <ContextRing
                  breakdown={contextBreakdown}
                  messageCount={messages.length}
                  busy={busy}
                  onCompact={() => void submit("/compact", [])}
                />
              </>
            )}
          />
        </div>
      </div>
    </div>

    {/* Contextual Right Outputs Drawer: collapsed by default; opens only when active thread has outputs */}
    {inspectorOpen && (
      <>
        <button
          type="button"
          aria-label={t("Hide outputs")}
          onClick={onCloseInspector}
          className="absolute inset-0 z-10 bg-black/10 @[820px]:hidden"
        />
        <div className="absolute inset-y-0 right-0 z-20 flex h-full shadow-lg @[820px]:static @[820px]:z-auto @[820px]:shadow-none">
          <AgentInspector
            workspaceId={workspaceId}
            temporary={active.temporary}
            busy={busy}
            threadId={active.id}
            project={activeProject}
            activeView={view}
            steps={allSteps}
            pages={pages}
            memories={memories}
            prefetchedTasks={threadTasks}
            onClose={() => onCloseInspector?.()}
          />
        </div>
      </>
    )}
    </div>
  );
}

const MessageList=memo(function MessageList({messages,live,visibility,forkBusy,workspaceId,threadId,busy,pages=[],issues=[],artifacts=[],onFork,onEdit,onCopy,onRefreshSkills,system}:{messages:UiMessage[];live:boolean;visibility:string;forkBusy:string|null;workspaceId:string;threadId:string;busy:boolean;pages?:InspectorPageRef[];issues?:IssueRefEntry[];artifacts?:ArtifactRefEntry[];onFork:(id:string)=>void;onEdit:(text:string)=>void;onCopy:(text:string)=>void;onRefreshSkills?:(force?:boolean)=>void;
 /** design-final p04/02–03: the first message of a task run or a proactive check, as one line. */
 system?:ReactNode}){
 const t=useT();
 const { openPage, openIssue } = useUI();
 const pageCtx = useMemo<PageContext>(() => {
   const lookup: PageContext["lookup"] = {};
   for (const p of pages) {
     const entry = { id: p.id, title: p.title, icon: null };
     lookup[p.id] = entry;
     if (p.title.trim()) lookup[p.title.trim().toLowerCase()] = entry;
   }
   return { base: `/${workspaceId}/docs/`, lookup, onOpen: (id) => openPage(id) };
 }, [pages, workspaceId, openPage]);
 const issueCtx = useMemo<IssueContext>(() => {
   const lookup: IssueContext["lookup"] = {};
   for (const item of issues) lookup[item.id] = item;
   return { lookup, onOpen: (id) => openIssue(id) };
 }, [issues, openIssue]);
 const artifactCtx = useMemo<ArtifactContext>(() => {
   const lookup: ArtifactContext["lookup"] = {};
   for (const a of artifacts) {
     lookup[a.id] = a;
     if (a.name.trim()) lookup[a.name.trim().toLowerCase()] = a;
   }
   // Also index any artifact published live inside this conversation so it is immediately clickable!
   for (const msg of messages) {
     for (const step of msg.steps) {
       if (step.kind !== "tool" || !step.detail) continue;
       const dot = step.title.indexOf(".");
       const toolName = dot > 0 ? step.title.slice(dot + 1) : step.title;
       if (toolName !== "publish_artifact") continue;
       try {
         const parsed = JSON.parse(step.detail) as { output?: unknown; result?: unknown; arguments?: Record<string, unknown> };
         const rawOut = typeof parsed.output === "string" ? parsed.output : typeof parsed.result === "string" ? parsed.result : "";
         const outObj = rawOut ? (JSON.parse(rawOut) as { id?: string; name?: string; downloadUrl?: string; sizeBytes?: number }) : null;
         if (outObj?.id && outObj.name) {
           const rec: ArtifactRefEntry = {
             id: outObj.id,
             name: outObj.name,
             sizeBytes: outObj.sizeBytes,
             downloadUrl: outObj.downloadUrl || `/api/files/artifacts/${outObj.id}`,
           };
           lookup[rec.id] = rec;
           lookup[rec.name.trim().toLowerCase()] = rec;
         }
       } catch { /* ignore partial detail */ }
     }
   }
   return { lookup };
 }, [artifacts, messages]);
 const stepContext = useMemo(
   () => ({ workspaceId, threadId, pages: pageCtx, issues: issueCtx, artifacts: artifactCtx, onRefreshSkills }),
   [workspaceId, threadId, pageCtx, issueCtx, artifactCtx, onRefreshSkills]
 );
 const pageByLower = useMemo(() => {
   const map = new Map<string, InspectorPageRef>();
   for (const page of pages) {
     if (page.title.trim()) map.set(page.title.trim().toLowerCase(), page);
   }
   return map;
 }, [pages]);
 return <>{messages.map((message,index)=>{
            if (index === 0 && system && message.role === "user")
              return <p key={message.id} data-turn-id={message.id} data-testid="thread-system-line" className="flex items-center justify-center gap-1.5 text-small tabular-nums text-muted">{system}</p>;
            const synthetic = message.id.startsWith("local-") || message.id.startsWith("streaming-");
            const sharedForkButton =
              visibility === "shared" && !synthetic ? (
                <button
                  type="button"
                  disabled={forkBusy === message.id}
                  onClick={() => void onFork(message.id)}
                  className="mt-1 flex items-center gap-1 text-caption text-faint transition-colors hover:text-muted disabled:opacity-50"
                  data-testid="fork-message"
                >
                  <GitBranch size={11} />
                  {t(forkBusy === message.id ? "Opening private chat…" : "Continue in private chat")}
                </button>
              ) : null;
            // Real document & artifact outputs produced/touched by this assistant turn
            const touchedDocs: InspectorPageRef[] = [];
            const publishedArtifacts: ArtifactRefEntry[] = [];
            if (message.role === "assistant" && !live && message.steps.length > 0) {
              const seenDocs = new Set<string>();
              const seenArts = new Set<string>();
              for (const step of message.steps) {
                if (step.kind !== "tool") continue;
                const dot = step.title.indexOf(".");
                const toolName = dot > 0 ? step.title.slice(dot + 1) : step.title;
                if (toolName === "publish_artifact") {
                  const fmt = formatAgentStep(step, t);
                  const hit = fmt.target ? artifactCtx.lookup[fmt.target.trim().toLowerCase()] : undefined;
                  if (hit && !seenArts.has(hit.id)) {
                    seenArts.add(hit.id);
                    publishedArtifacts.push(hit);
                  }
                  continue;
                }
                if (
                  pages.length === 0 ||
                  (toolName !== "get_doc" &&
                    toolName !== "get_page" &&
                    toolName !== "edit_doc" &&
                    toolName !== "update_page" &&
                    toolName !== "create_doc" &&
                    toolName !== "create_page")
                ) {
                  continue;
                }
                const fmt = formatAgentStep(step, t);
                if (fmt.target) {
                  const hit = pageByLower.get(fmt.target.trim().toLowerCase());
                  if (hit && !seenDocs.has(hit.id)) {
                    seenDocs.add(hit.id);
                    touchedDocs.push(hit);
                  }
                }
              }
            }
            return message.role === "user" ? (
              <Fragment key={message.id}>
              {message.harnessNote && <SavedHarnessDivider note={message.harnessNote} />}
              <div data-turn-anchor data-turn-id={message.id} className="group/message flex flex-col items-end gap-1 rounded-xl transition-colors">
                {message.author && (
                  <span className="px-1 text-small text-faint" data-testid="message-author">
                    {message.author}
                  </span>
                )}
                <UserMessageBody content={message.content} bubbleClass={"max-w-[85%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl rounded-br-md bg-elevated px-3.5 py-2.5 text-prose leading-[1.6]"} />
                {sharedForkButton}
                <div className="flex items-center gap-1 text-meta text-faint opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100 [@media(hover:none)]:opacity-100">
                  {message.createdAt && <span suppressHydrationWarning className="mr-0.5 tabular-nums">{clock(message.createdAt)}</span>}
                  <button
                    type="button"
                    disabled={busy}
                    title={t("Edit and resend")}
                    aria-label={t("Edit and resend")}
                    onClick={() => { onEdit(splitAttachments(message.content).text); }}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text disabled:opacity-40 max-[600px]:h-9 max-[600px]:w-9"
                  >
                    <Pencil size={12} aria-hidden />
                  </button>
                  <button
                    type="button"
                    title={t("Copy")}
                    aria-label={t("Copy")}
                    onClick={() => void copyText(message.content).then((ok) => onCopy(t(ok ? "Copied" : "Could not copy")))}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text max-[600px]:h-9 max-[600px]:w-9"
                  >
                    <Copy size={12} aria-hidden />
                  </button>
                </div>
              </div>
              </Fragment>
            ) : (() => {
              const blocks = buildAssistantTimeline(message.content, message.steps);
              const isStreamingTail = live && index === messages.length - 1;
              const hasRunningStep = isStreamingTail && message.steps.some((step) => step.status === "running");
              const copyTextValue =
                blocks
                  .filter((block): block is Extract<AssistantBlock, { type: "text" }> => block.type === "text")
                  .map((block) => block.text)
                  .join("\n\n") || message.content;
              return (
              <div
                key={message.id}
                data-turn-anchor
                style={live ? undefined : { contentVisibility: "auto", containIntrinsicSize: "auto 150px" }}
                className="group/assistant min-w-0 text-prose leading-[1.65] [&_strong]:font-semibold"
              >
                {blocks.length > 0 ? (
                  <div className="space-y-2.5">
                    {blocks.map((block, blockIndex) =>
                      block.type === "text" ? (
                        <Markdown
                          key={`text-${blockIndex}`}
                          source={block.text}
                          preset="chat"
                          pages={pageCtx}
                          issues={issueCtx}
                          artifacts={artifactCtx}
                        />
                      ) : (
                        <StepContext.Provider key={`steps-${block.steps[0].key}`} value={stepContext}>
                          <StepList
                            steps={block.steps}
                            live={isStreamingTail && blockIndex === blocks.length - 1}
                          />
                        </StepContext.Provider>
                      )
                    )}
                  </div>
                ) : isStreamingTail ? (
                  <TurnStatus startedAt={message.startedAt} />
                ) : null}
                {isStreamingTail && blocks.length > 0 && !hasRunningStep && <TurnStatus inline startedAt={message.startedAt} />}
                {!live && (publishedArtifacts.length > 0 || touchedDocs.length > 0) && (
                  <div className="mt-3 flex flex-col gap-1.5">
                    {publishedArtifacts.slice(0, 2).map((art) => (
                      <a
                        key={art.id}
                        href={art.downloadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2.5 rounded-[10px] border border-border bg-surface px-3 py-2 transition-colors hover:border-border-strong hover:bg-bg"
                      >
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-bg text-[#b45309]">
                          <Package size={14} aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-small font-medium text-text">{art.name}</div>
                          <div className="text-caption text-faint">{t("Output file")}</div>
                        </div>
                        <span className="inline-flex h-7 shrink-0 items-center rounded-[7px] border border-border bg-bg px-2.5 text-caption font-medium text-text transition-colors hover:bg-active">{t("Open")}</span>
                      </a>
                    ))}
                    {touchedDocs.slice(0, 2).map((doc) => (
                      <div key={doc.id} className="flex items-center gap-2.5 rounded-[10px] border border-border bg-surface px-3 py-2 transition-colors hover:border-border-strong hover:bg-bg">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-bg text-[#245bdb]">
                          <FileText size={14} aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-small font-medium text-text">{doc.title}</div>
                          <div className="text-caption text-faint">{t("Document")}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => openPage(doc.id)}
                          className="inline-flex h-7 shrink-0 items-center rounded-[7px] border border-border bg-bg px-2.5 text-caption font-medium text-text transition-colors hover:bg-active"
                        >
                          {t("Open")}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {!live && Boolean(message.content.trim()) && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-meta tabular-nums text-faint">
                    {message.createdAt && <span suppressHydrationWarning>{clock(message.createdAt)}</span>}
                    <button
                      type="button"
                      title={t("Copy")}
                      aria-label={t("Copy")}
                      onClick={() => void copyText(copyTextValue).then((ok) => onCopy(t(ok ? "Copied" : "Could not copy")))}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text max-[600px]:h-9 max-[600px]:w-9"
                    >
                      <Copy size={12} aria-hidden />
                    </button>
                    {!synthetic && (
                      <button
                        type="button"
                        disabled={busy || forkBusy === message.id}
                        title={t("Branch from here")}
                        aria-label={t("Branch from here")}
                        onClick={() => void onFork(message.id)}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text disabled:opacity-40 max-[600px]:h-9 max-[600px]:w-9"
                      >
                        <GitBranch size={12} aria-hidden />
                      </button>
                    )}
                  </div>
                )}
                {message.steps.some(isSkillResultStep) && (
                  <StepContext.Provider value={stepContext}>
                    {message.steps.filter(isSkillResultStep).map((step) => <SkillResultCard key={step.key} step={step} />)}
                  </StepContext.Provider>
                )}
                {message.steps.some((step) => /(^|\.)remember$/.test(step.title) && step.status === "done") && (
                  <StepContext.Provider value={stepContext}>
                    {message.steps.filter((step) => /(^|\.)remember$/.test(step.title) && step.status === "done").map((step) => <RememberCard key={step.key} step={step} />)}
                  </StepContext.Provider>
                )}
                {sharedForkButton}
              </div>
              );
            })();
})}</>;
});
