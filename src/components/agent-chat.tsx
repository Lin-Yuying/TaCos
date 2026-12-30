"use client";
import { HEADER_INSET } from "@/lib/page-chrome";

import { loadAgentHistoryAction,loadAgentStepDetailAction } from "@/app/agent-actions";
import { ThreadSidebar } from "@/components/thread-sidebar";
import { ThreadMenu } from "@/components/thread-menu";
import { AgentInspector, type InspectorMemoryItem, type InspectorPageRef } from "@/components/agent-inspector";
import { HarnessGlyph } from "@/components/agent-harness-glyph";
import { PermissionModeChip } from "@/components/agent-permission-chip";
import { useStoredJson } from "@/lib/use-stored-json";
import { useDraft } from "@/lib/ui/draft-store";
import { readJson } from "@/lib/ui/request";
import { useAgentModelChoices } from "@/lib/ui/agent-model-choices";
import { LIVE_EVENT } from "@/components/live-refresh";

import { createContext,useContext,useCallback,memo, Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Brain,
  Cpu,
  Dot,
  ExternalLink,
  EyeOff,
  FileText,
  Folder,
  GitBranch,
  Info,
  Link2,
  Loader2,
  Lock,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  Paperclip,
  Plus,
  Search,
  Settings2,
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
import { Menu, MenuItem } from "@/components/menu";
import { useUI } from "@/components/ui-context";
import { ThreadGeneratedTasks } from "@/components/thread-generated-tasks";
import { Markdown } from "@/components/markdown";
import { commandsForHarness } from "@/lib/harness/commands";
import type { HarnessCommand } from "@/lib/harness/types";
import {
  AGENT_ATTACHMENT_MAX_COUNT,
  AGENT_DRAFT_PAGE,
  messageWithAttachments,
  splitAttachments,
  type AgentAttachment,
} from "@/lib/agent-attachments.shared";
import { uploadPageFile } from "@/lib/upload-client";
import { rememberHarness, streamAiEdit, type AgentApprovalCard, type AgentStepFrame } from "@/lib/ai-client";
import {
  deleteAgentThreadAction,
  forkAgentThreadFromMessageAction,
  renameAgentThreadAction,
  setAgentThreadApprovalAction,
  setAgentThreadEngineAction,
  setAgentThreadModelAction,
  setAgentThreadPinnedAction,
  setAgentThreadProjectAction,
  setAgentThreadUnreadAction,
  setAgentThreadVisibilityAction,
  startAgentThreadAction,
  getHarnessSubscriptionAction,
  previewHarnessSwitchAction,
} from "@/app/agent-actions";
import {
  AGENT_APPROVALS,
  AGENT_ENGINE_IDS,
  type AgentEngineId,
  type AgentHarnessOption,
  type AgentSkill,
  type CodexModel,
} from "@/lib/ai-constants";
import type { AgentApproval, AgentThread, AgentThreadDetail, HarnessNote } from "@/lib/agent-threads";
import { HARNESS_LABEL, harnessAccount } from "@/lib/org/harness-labels";
import type { MyAgentHeader, MyAgentRowState, MyAgentThreadView } from "@/lib/org/my-agent";
import type { Suggestion } from "@/lib/org/proactive";
import { translateApprovalMessage } from "@/lib/org/candidate-i18n";
import { formatPersonalAutomationTitle } from "@/lib/org/personal-automation-text";
import { formatAgentStep, groupAgentSteps, type GroupedStepItem, type StepIconKind } from "@/lib/agent-step-format";
import type { Status } from "@/lib/issues";
import { addRunInstructionAction, dismissSuggestionAction, forgetMemoryAction, letItDoItAction, stopAgentRunAction } from "@/app/my-agent-actions";
import { interpolate, useLocale, useT } from "@/components/i18n-context";
import { MyAgentSettingsDialog, useMyAgentSettingsHref } from "@/components/my-agent-settings";

type ProjectOption = { id: string; name: string; key: string; color: string; icon?: string | null };

type UiMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
  steps: AgentStepFrame[];
  // H-COLLAB-09: set when another member wrote this message in a shared chat.
  author?: string | null;
  /** The harness that wrote an assistant reply (H11). */
  engine?: string | null;
  /** On a user message: the turn it started ran on another harness than the reply before. */
  harnessNote?: HarnessNote | null;
};

// H11: a turn on another harness than the last reply starts with a divider that says who
// answers, which account it spends and how much of the conversation it was given.
function accountText(t: ReturnType<typeof useT>, account: HarnessNote["account"], label: string) {
  return account === "api" ? t("your API") : account === "sign-in" ? t("{harness} sign-in", { harness: label }) : t("{harness}'s own setup", { harness: label });
}

function HarnessDivider({ testId, parts }: { testId: string; parts: (string | null)[] }) {
  return (
    <div data-testid={testId} className="flex items-center gap-3 text-small text-muted">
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

// Thinking keeps its own rows. Runs of tools and commands fold into one bounded group, open while
// the turn is on its last run and shut once something follows; a group the user opens stays open.
function StepListContent({ steps, live }: { steps: AgentStepFrame[]; live: boolean }) {
  const t = useT();
  const runs: AgentStepFrame[][] = [];
  // design-final p04/04: a remember call shows as its own card below the reply.
  // A thinking block the model kept to itself has nothing to open; the turn status already says it is thinking.
  // ("Thinking…" is the title older Codex turns stored for such a block.)
  const blank = (one: AgentStepFrame) => one.kind === "thinking" && !one.detail && !one.detailAvailable && (!one.title.trim() || one.title === "Thinking…");
  for (const step of steps.filter((one) => !blank(one) && !(/(^|\.)remember$/.test(one.title) && one.status === "done"))) {
    const last = runs[runs.length - 1];
    if (step.kind !== "thinking" && last && last[0].kind !== "thinking") last.push(step);
    else runs.push([step]);
  }
  return (
    <div className="mb-2.5 space-y-0.5">
      {runs.map((run, index) => {
        if (run[0].kind === "thinking") return run.map((step) => <StepLine key={step.key} step={step} />);
        const grouped = groupAgentSteps(run, t);
        const isLastLive = live && index === runs.length - 1;
        // A single isolated step reads directly on one quiet line; 2+ completed steps fold behind a clean summary.
        if (run.length === 1 && grouped.length === 1) {
          return grouped.map((entry) => <StepLine key={entry.key} step={entry.step} group={entry} />);
        }
        const failed = run.filter((step) => step.status === "error" || step.status === "denied").length;
        const running = run.some((step) => step.status === "running");
        const activeStep = [...run].reverse().find((step) => step.status === "running");
        const activeLabel = activeStep ? formatAgentStep(activeStep, t) : null;
        const distinctActions: string[] = [];
        for (const item of grouped) {
          if (!distinctActions.includes(item.display.action)) distinctActions.push(item.display.action);
          if (distinctActions.length >= 3) break;
        }
        const actionHint = distinctActions.join(" · ");
        return (
          <StepGroup key={run[0].key} grouped={grouped} live={isLastLive}>
            <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-[7px] px-1.5 py-0.5 -ml-1.5 text-small tabular-nums text-faint transition-colors hover:bg-surface hover:text-text [&::-webkit-details-marker]:hidden">
              <ChevronRight size={12} className="shrink-0 text-faint transition-transform group-open/run:rotate-90" />
              <span className="shrink-0">{t("{count} steps", { count: String(run.length) })}</span>
              {running ? (
                <>
                  <Loader2 size={11} className="shrink-0 animate-spin text-muted" />
                  {activeLabel && <span className="min-w-0 truncate text-meta text-faint">{activeLabel.action}{activeLabel.target ? ` · ${activeLabel.target}` : ""}</span>}
                </>
              ) : actionHint ? (
                <span className="min-w-0 truncate text-meta text-faint">· {actionHint}</span>
              ) : null}
              {failed > 0 && (
                <span className="shrink-0 text-caption text-danger">
                  {t("{count} failed", { count: String(failed) })}
                </span>
              )}
            </summary>
          </StepGroup>
        );
      })}
    </div>
  );
}

const StepList = memo(StepListContent);
function StepGroup({ grouped, live, children }: { grouped: GroupedStepItem[]; live: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState<boolean | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const open = opened ?? live;
  useEffect(() => {
    if (live && open && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [live, open, grouped.length]);
  return (
    <details
      className="group/run"
      open={open}
      onToggle={(event) => {
        if (event.currentTarget.open !== open) setOpened(event.currentTarget.open);
      }}
    >
      {children}
      {open && (
        <div
          ref={listRef}
          data-testid="step-group-list"
          className="ml-2 mt-1 max-h-[208px] space-y-0.5 overflow-y-auto border-l border-border pl-2.5 pr-1"
        >
          {grouped.map((entry) => (
            <StepLine key={entry.key} step={entry.step} group={entry} />
          ))}
        </div>
      )}
    </details>
  );
}
const StepContext = createContext<{ workspaceId: string; threadId: string } | null>(null);
function TurnStatus({ inline = false }: { inline?: boolean }) {
  const t = useT();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span
      className={`inline-flex items-center gap-1.5 tabular-nums text-faint ${inline ? "mt-2 text-meta" : "text-small"}`}
      data-testid="turn-status"
    >
      <Loader2 size={12} className="shrink-0 animate-spin text-muted" aria-hidden />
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
function TurnError({ error }: { error: string }) {
  const t = useT();
  const [message, log] = error.split(" Log: ");
  return (
    <div className="mb-2 px-1 text-small" data-testid="turn-error">
      <p className="text-danger">{translateTurnError(message, t)}</p>
      {log && <p className="mt-0.5 break-all text-caption text-faint">{t("Log: {path}", { path: log })}</p>}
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
  const [expanded, setExpanded] = useState(false);
  if (step.kind === "thinking") {
    return (
      <details className="group/step" data-testid="thinking-step" onToggle={(event) => { setExpanded(event.currentTarget.open); if (event.currentTarget.open) load(); }}>
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded px-1 py-0.5 text-small leading-[18px] text-muted transition-colors hover:bg-elevated hover:text-text [&::-webkit-details-marker]:hidden">
          <Sparkles size={12} className="shrink-0 text-faint" />
          <span className="shrink-0">{t("Thinking")}</span>
          <span className="min-w-0 truncate text-meta text-faint">{step.title}</span>
        </summary>
        {expanded && (
          <div className="mb-1 ml-5 mt-1 border-l border-border-soft pl-3 text-small text-muted">
            {loadError ? <p className="text-danger">{t(loadError)}</p> : <Markdown source={step.detail ?? step.title} />}
          </div>
        )}
      </details>
    );
  }
  if (isTerminalError) {
    const reason = (loadError ?? stepDetail(step)).trim();
    const [message, log] = reason ? reason.split(" Log: ") : ["", undefined];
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
  const rowContent = (
    <>
      {step.status === "running"
        ? <LoaderCircle size={12} className="shrink-0 animate-spin text-muted" />
        : <StepIcon kind={display.iconKind} />}
      <span className={`shrink-0 text-small leading-[18px] ${step.status === "running" ? "text-text" : "text-muted"}`}>
        {display.action}
      </span>
      {display.target && (
        <span
          className={`min-w-0 truncate text-meta leading-[18px] text-faint ${display.monoTarget ? "font-mono" : ""}`}
          title={display.target}
        >
          {display.target}
        </span>
      )}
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
    <details className="group/step" data-testid="agent-step-line" onToggle={(event) => { setExpanded(event.currentTarget.open); if (event.currentTarget.open) load(); }}>
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-elevated [&::-webkit-details-marker]:hidden">
        {rowContent}
      </summary>
      {detail && (
        <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md border border-border bg-surface p-2 font-mono text-meta leading-relaxed text-muted">
          {detail}
        </pre>
      )}
    </details>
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
      <p className="mt-2 break-words [overflow-wrap:anywhere] text-small leading-relaxed text-text">{translateApprovalMessage(card.message, t)}</p>
      {card.description && <p className="mt-1 break-words [overflow-wrap:anywhere] text-small leading-relaxed text-muted">{t(card.description)}</p>}
      {card.params && (
        <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-border-soft bg-surface px-2.5 py-2 font-mono text-caption leading-[1.55] text-text">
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
      triggerClassName="flex h-7 items-center gap-1.5 rounded-[7px] px-1.5 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
      trigger={
        <>
          {current ? (
            <ProjectIcon color={current.color} icon={current.icon} size={13} />
          ) : (
            <Folder size={13} className="shrink-0" />
          )}
          <span className="max-w-[clamp(64px,16cqw,138px)] truncate" title={current?.name}>{current?.name ?? t("Project")}</span>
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
          <div className="my-1 border-t border-border" />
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

// design-final p04/06: a plain section label inside a menu.
function MenuLabel({ children }: { children: ReactNode }) {
  return <p className="px-2 pb-1 pt-1.5 text-small text-muted">{children}</p>;
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="px-2 pb-1 pt-2 text-caption font-semibold uppercase tracking-[0.06em] text-faint">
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

function ComposerSubscription({ workspaceId, engine, inline }: { workspaceId: string; engine: AgentEngineId; inline?: boolean }) {
  const t = useT();
  const locale = useLocale() === "zh" ? "zh-CN" : "en-US";
  const [info, setInfo] = useState<{ source: string; windows: { id: string; label: string; remainingPercent: number; resetsAt: string | null }[]; hint: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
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
  return inline ? (
    <span data-testid="composer-subscription" title={title} className="text-meta tabular-nums text-faint">
      {first
        ? first.resetsAt
          ? t("Plan {percent}% left, resets {when}", { percent: String(Math.round(first.remainingPercent)), when: resetDay(first.resetsAt, locale) })
          : t("Plan {percent}% left", { percent: String(Math.round(first.remainingPercent)) })
        : info || failed ? t("Plan: not reported") : t("Plan…")}
    </span>
  ) : (
    <p data-testid="composer-subscription" title={title} className="px-2 py-1 text-small tabular-nums text-faint">
      {first
        ? first.resetsAt
          ? t("Plan {percent}% left, resets {when}", { percent: String(Math.round(first.remainingPercent)), when: resetDay(first.resetsAt, locale) })
          : t("Plan {percent}% left", { percent: String(Math.round(first.remainingPercent)) })
        : info || failed ? t("Plan: not reported") : t("Plan…")}
    </p>
  );
}

// design-final p04/06: one chip for this chat's harness, model and reasoning effort. Changing it
// changes this chat only; My agent's own default is set in its settings.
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
  serverMode = false,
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
  const settingsHref = useMyAgentSettingsHref();
  const { scope } = useUI();
  const choices = useAgentModelChoices(workspaceId, scope, value, !disabled);
  const list = choices.models ?? models;
  const picked = list.find((entry) => entry.slug === model);
  const modelName = (entry: CodexModel) =>
    !entry.slug ? t(entry.label) : value === "codex" && !entry.slug.includes("/") ? prettyModel(entry.label) : entry.label;
  const efforts = picked?.efforts.map((level) => ({ ...level, label: t(level.label) })) ?? [];
  const effortLabel = efforts.find((level) => level.id === effort)?.label;
  const harness = engines.find((entry) => entry.id === value);
  const harnessText = t(harness?.label ?? HARNESS_LABEL[value] ?? value);
  const label = [harnessText, picked ? modelName(picked) : model || null, effortLabel ?? null].filter(Boolean).join(" · ");
  const readyEngines = engines.filter((entry) => entry.available);
  const unreadyEngines = engines.filter((entry) => !entry.available);
  return (
    <Menu
      width={340}
      maxHeight={456}
      align={align}
      disabled={disabled}
      className="min-w-0"
      onOpenChange={(open) => { if (open) choices.refresh(); }}
      triggerClassName="flex h-7 max-w-full items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-[color,background-color,scale] duration-120 ease-out hover:bg-elevated hover:text-text active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
      trigger={
        <span data-testid="composer-harness" className="flex min-w-0 items-center gap-1.5">
          <HarnessGlyph engine={value} size={12} />
          <span className="max-w-[clamp(96px,26cqw,220px)] truncate">{label}</span>
          <ChevronDown size={11} className="shrink-0 opacity-60" aria-hidden />
        </span>
      }
    >
      {(close) => (
        <div data-testid="composer-harness-menu">
          <MenuLabel>{t("Harness for this chat")}</MenuLabel>
          {readyEngines.map((entry) => (
            <MenuItem key={entry.id} active={entry.id === value} onSelect={() => onEngine(entry.id)}>
              <HarnessGlyph engine={entry.id} size={13} className="text-muted" />
              <span className="min-w-0 flex-1 truncate text-left">{t(entry.label)}</span>
              <span className="shrink-0 text-small text-muted">
                {entry.id === agentEngine
                  ? t("My agent’s default")
                  : entry.source === "api"
                    ? t("API")
                    : entry.id === "acp"
                      ? t(serverMode ? "Desktop runner · ACP" : "Local · ACP")
                      : t(serverMode ? "Desktop runner" : "Local")}
              </span>
            </MenuItem>
          ))}
          {unreadyEngines.map((entry) => (
            <MenuItem key={entry.id} active={entry.id === value} disabled onSelect={() => onEngine(entry.id)}>
              <HarnessGlyph engine={entry.id} size={13} className="text-faint" />
              <span className="min-w-0 flex-1 truncate text-left">{t(entry.label)}</span>
              <span className="shrink-0 text-small text-faint">{t("Not set up")}</span>
            </MenuItem>
          ))}
          <div className="-mx-1.5 my-1.5 h-px bg-border" />
          <MenuLabel>{t("Model")}</MenuLabel>
          {choices.loading && !list.length && <p role="status" className="px-2 py-1 text-small text-faint">{t("Loading…")}</p>}
          {choices.stale && <p className="px-2 py-1 text-small text-muted">{t("Could not refresh models. Your selection has not changed.")}</p>}
          <div className="max-h-[210px] overflow-y-auto">
            {list.map((entry) => (
              <MenuItem
                key={entry.slug}
                active={entry.slug === model}
                onSelect={() => {
                  const nextEffort = entry.efforts.some((level) => level.id === effort) ? effort : entry.defaultEffort;
                  onModel(entry.slug, nextEffort);
                  if (entry.efforts.length <= 1) close();
                }}
              >
                <span className="min-w-0 flex-1 truncate text-left">{modelName(entry)}</span>
                {entry.slug === defaultModel && <span className="shrink-0 text-small text-muted">{t("Default")}</span>}
              </MenuItem>
            ))}
          </div>
          {efforts.length > 1 && (
            <>
              <div className="-mx-1.5 my-1.5 h-px bg-border" />
              <MenuLabel>{t("Reasoning effort")}</MenuLabel>
              <div role="radiogroup" aria-label={t("Reasoning effort")} className="mx-1 mb-1 flex rounded-[7px] bg-elevated p-0.5">
                {efforts.map((level) => (
                  <button
                    key={level.id}
                    type="button"
                    role="radio"
                    aria-checked={level.id === effort}
                    onClick={() => onModel(model, level.id)}
                    className={`min-w-0 flex-1 truncate rounded-[6px] px-1.5 py-1 text-small transition-colors ${level.id === effort ? "bg-bg font-medium text-text shadow-sm" : "text-muted hover:text-text"}`}
                  >
                    {level.label}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="-mx-1.5 my-1.5 h-px bg-border" />
          <Link href={settingsHref(workspaceId, "general")} scroll={false} onClick={close} className="block rounded-[7px] px-2 py-1.5 text-small text-muted hover:bg-active hover:text-text">
            {t("Change the default in My agent settings")}
          </Link>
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
    run.status === "running" ? <><LoaderCircle size={13} className="animate-spin text-[#f2c94c]" aria-hidden />{t("Running")} · <span suppressHydrationWarning>{t("{count} min", { count: String(minutes) })}</span></>
    : run.status === "queued" ? <>{t("Queued")}</>
    : run.status === "failed" ? <span className="text-[#d93025]">{t("Failed")}</span>
    : run.status === "cancelled" ? <>{t("Stopped")}</>
    : run.review === "pending" ? <span className="text-[#f2994a]">{t("Waiting for your review")}</span>
    : <>{t("Done")}</>;
  return <span data-testid="run-state" className="ml-1.5 flex shrink-0 items-center gap-1 text-small text-muted">{body}</span>;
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
                <button type="button" disabled={busy !== null} onClick={() => void act(one.id, dismissSuggestionAction)} className="h-7 shrink-0 rounded-[7px] px-2 text-small text-muted hover:bg-elevated hover:text-text disabled:opacity-50">
                  {t("Dismiss")}
                </button>
                <button type="button" data-testid="let-it-do-it" disabled={busy !== null} onClick={() => void act(one.id, letItDoItAction)} className="h-7 shrink-0 rounded-[7px] border border-border-strong bg-bg px-3 text-small font-medium text-text hover:bg-elevated disabled:opacity-50">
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

// design-final p04/05: a temporary chat is still with My agent, without its memory.
function TemporaryToggle({ value, onChange, disabled }: { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="composer-temporary"
      aria-pressed={value}
      disabled={disabled}
      onClick={() => onChange(!value)}
      title={t("Temporary chats use no memory and keep none")}
      className={`flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-small transition-colors ${value ? "bg-elevated text-text" : "text-muted hover:bg-elevated hover:text-text"}`}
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

/** Circular context meter inside the composer toolbar (Claude Code + OpenCode pattern). */
function ContextRing({ contextChars }: { contextChars: number }) {
  const t = useT();
  if (contextChars <= 0) return null;
  const tokens = Math.round(contextChars / 4);
  const pct = Math.max(1, Math.min(100, Math.round((tokens / 128_000) * 100)));
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - pct / 100);
  const stroke = pct >= 85 ? "#d93025" : pct >= 65 ? "#955006" : "#245bdb";
  const label = tokens >= 1000 ? `${Math.max(1, Math.round(tokens / 1000))}k` : `${pct}%`;
  return (
    <span
      data-testid="context-meter"
      title={t("About {tokens} tokens in this conversation. Long API-agent threads are summarized, not stopped.", { tokens: tokens.toLocaleString() })}
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-1.5 text-caption tabular-nums text-faint"
    >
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
      <span>{label}</span>
    </span>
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
  skills,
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
  // Skills this machine's Codex can load; typing "@" lists them.
  skills?: AgentSkill[];
  /** Currently selected harness engine; typing "/" at start lists its native slash commands. */
  engine?: string;
  // Workspace admins may add and delete the skill folders Codex reads on this machine.
  // While a turn runs, Send takes the message anyway and the caller queues it.
  queueWhileBusy?: boolean;
  /** design-final p04/05: a temporary chat's card has a dashed border. */
  temporary?: boolean;
  uploadsDisabled?: boolean;
}) {
  const router = useRouter();
  const t = useT();
  const {confirm}=useUI();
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
  const matches = mention ? matchSkills(skills ?? [], mention.query) : [];
  const slashCommands: HarnessCommand[] = useMemo(() => {
    if (!slash || !engine || engine === "api") return [];
    const list = commandsForHarness(engine);
    const q = slash.query.toLowerCase();
    return q ? list.filter((cmd) => cmd.name.toLowerCase().includes(q) || cmd.description.toLowerCase().includes(q)) : list;
  }, [slash, engine]);
  // Plugin skills can shadow a plain skill of the same name; one row per token.
  const visibleSkills = (() => {
    const seen = new Set<string>();
    return (skills ?? []).filter((skill) => {
      const key = skillToken(skill).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  })();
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
    // Leading native slash command menu for the active harness (switches live when engine switches).
    const before = next.slice(0, pos);
    const slashMatch = /^\/([a-zA-Z0-9_:-]{0,32})$/.exec(before);
    if (slashMatch && engine && engine !== "api" && commandsForHarness(engine).length > 0) {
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

  function insertSlashCommand(cmd: HarnessCommand) {
    const pos = box.current?.selectionStart ?? value.length;
    setSlash(null);
    writeToken(0, pos, `/${cmd.name} `);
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
      {slash && slashCommands.length > 0 && (
        <div
          ref={panel}
          data-testid="harness-slash-menu"
          className="tacos-popover-enter origin-bottom absolute inset-x-0 bottom-full z-50 mb-2 overflow-hidden rounded-xl bg-overlay shadow-[var(--shadow-popover)]"
        >
          <div className="flex items-center justify-between px-3 pb-1 pt-2 text-caption text-faint">
            <span className="font-medium tracking-wide">
              {t("{harness} commands", { harness: HARNESS_LABEL[engine ?? ""] ?? engine ?? "Harness" })}
            </span>
            <span>↑↓ Enter</span>
          </div>
          <div className="max-h-[248px] overflow-y-auto p-1">
            {slashCommands.map((cmd, index) => (
              <button
                key={cmd.name}
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  insertSlashCommand(cmd);
                }}
                onClick={() => insertSlashCommand(cmd)}
                onMouseEnter={() => setActive(index)}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  index === active ? "bg-elevated" : ""
                }`}
              >
                <span className="font-mono text-small font-medium text-text">/{cmd.name}</span>
                {cmd.argumentHint && <span className="font-mono text-caption text-faint">{cmd.argumentHint}</span>}
                <span className="min-w-0 flex-1 truncate text-small text-muted">{cmd.description}</span>
                {cmd.source === "rpc" && (
                  <span className="shrink-0 rounded-full bg-surface px-1.5 text-caption text-faint">RPC</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
      {mention && matches.length > 0 && (
        <div
          ref={panel}
          className="tacos-popover-enter origin-bottom absolute inset-x-0 bottom-full z-50 mb-2 overflow-hidden rounded-xl bg-overlay shadow-[var(--shadow-popover)]"
        >
          <div className="flex items-center justify-between px-3 pb-1 pt-2 text-caption text-faint">
            <span className="font-medium uppercase tracking-wide">{t("Skills")}</span>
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
                <span className="mt-1 shrink-0 rounded-full border border-border px-1.5 text-caption leading-4 text-faint">
                  {t(skill.name.includes(":") ? "plugin" : skill.scope)}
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
          const files = event.clipboardData?.files;
          if (files?.length) {
            event.preventDefault();
            addFiles(files);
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
          if (slash && slashCommands.length > 0) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => (index + 1) % slashCommands.length);
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => (index - 1 + slashCommands.length) % slashCommands.length);
              return;
            }
            if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
              event.preventDefault();
              insertSlashCommand(slashCommands[Math.min(active, slashCommands.length - 1)]);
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
        <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1 @[340px]:flex-nowrap">
          {!onNew && (<button
            type="button"
            disabled={busy && !queueWhileBusy}
            onClick={() => fileInput.current?.click()}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-40"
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
              triggerClassName="flex h-7 w-7 items-center justify-center rounded-[7px] text-muted transition-[color,background-color,scale] duration-120 ease-out hover:bg-elevated hover:text-text active:scale-[0.94]"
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
                  <div className="my-1 border-t border-border" />
                  {/* Skills are made and changed under Team › Skills (design-final p23/04); this
                      computer's skill folders are read only. Kept above the long list. */}
                  <MenuItem
                    onSelect={() => {
                      close();
                      router.push(`/${workspaceId}/team?tab=skills`);
                    }}
                  >
                    <Wrench size={13} /> {t("Workspace skills…")}
                  </MenuItem>
                  <div className="my-1 border-t border-border" />
                  {/* The same skills "@" offers, without having to remember a name. */}
                  {visibleSkills.length > 0 ? (
                    <>
                      <div className="px-2 pb-1 pt-1 text-caption uppercase tracking-wide text-faint">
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
                            <span className="block truncate">@{skillToken(skill)}</span>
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
                    <div className="px-2 py-1.5 text-small text-faint">
                      {t("No skills found on this machine.")}
                    </div>
                  )}
                  <div className="my-1 border-t border-border" />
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
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 whitespace-nowrap @[360px]:flex-nowrap">
            {actions}
            <div className="ml-auto flex min-w-0 items-center gap-1">
              {rightActions}
              <button
                type="button"
                onClick={() => (stopping && onStop ? onStop() : submitComposer())}
                disabled={!stopping && (!canSend || submitDisabled)}
                className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] transition-[color,background-color,opacity,scale] duration-120 ease-out active:enabled:scale-[0.95] disabled:bg-elevated disabled:text-faint ${stopping ? "bg-text text-bg hover:bg-accent-hover" : "bg-accent text-white hover:bg-accent-hover"}`}
                aria-label={t(stopping ? "Stop" : busy ? "Send after this reply" : "Send")}
                title={t(stopping ? "Stop" : busy ? "Send after this reply" : "Send")}
              >
                {stopping ? <Square size={11} fill="currentColor" /> : <ArrowUp size={15} />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// The new-conversation visibility control sits under the card.
function ComposerContext({ children }: { children: ReactNode }) {
  return <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-1 px-1">{children}</div>;
}

function ThreadRenameInput({
  threadId,
  value,
  onChange,
  onCommit,
  onCancel,
}: {
  threadId: string;
  value: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  // Focus after the menu that opened this editor is gone: autoFocus would fire first and
  // the removed menu button would then drop focus to the body, committing instantly.
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      data-thread-rename={threadId}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={(event) => {
        // A conversation is listed twice (its project group and Recents), so both copies
        // render this editor. Focus passing between them must not end the edit.
        const next = event.relatedTarget as HTMLElement | null;
        if (next?.getAttribute("data-thread-rename") === threadId) return;
        onCommit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onCommit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      className="h-[24px] w-full min-w-0 rounded border border-border-strong bg-bg px-1.5 text-body outline-none"
    />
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
  onTemporary,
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
  onTemporary: (value: boolean) => void;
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
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-1 flex-col items-center justify-center px-[clamp(16px,4cqw,32px)] pb-[110px] pt-6">
        <div className="w-full max-w-[680px]" data-testid="agent-start">
          <h1 className="text-center text-heading font-semibold tracking-[-0.024em] text-text">
            {t(temporary ? "Temporary chat" : "What should we work on?")}
          </h1>
          <p className="mx-auto mt-2.5 max-w-[52ch] text-center text-body leading-[1.6] text-muted">
            {temporary
              ? <>{t("Still My agent, but it won’t use its memory here")}<br />{t("and won’t remember anything from this chat.")}</>
              : <>{t("Every chat is with My agent and uses what it remembers about you.")}<br />{t("Switching the harness here changes this chat only, not the agent.")}</>}
          </p>
          <div className="mt-6">
            <Composer
              workspaceId={workspaceId}
              value={text}
              onChange={setText}
              busy={busy}
              onSubmit={submit}
              placeholder={t("Message My agent")}
              inputRef={inputRef}
              onNew={() => setText("")}
              skills={engine === "codex" ? skills : []}
              engine={engine}
              temporary={temporary}
              actions={
                <>
                  <PermissionModeChip value={approval} onChange={onApproval} disabled={busy} />
                  <div data-agent-composer-project>
                    <ProjectChip projects={projects} value={projectId} onChange={onProject} disabled={busy} />
                  </div>
                  <TemporaryToggle value={temporary} onChange={onTemporary} disabled={busy} />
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
              openSuggestions.length > 0 ? (
                <div className="mt-6 flex flex-col gap-1" data-testid="agent-proactive-suggestions">
                  <div className="flex items-center gap-1.5 px-2.5 pb-1 text-caption font-medium text-faint">
                    <Sparkles size={12} aria-hidden />
                    <span>{t("Open suggestions from proactive checks")}</span>
                  </div>
                  {openSuggestions.slice(0, 4).map((item) => {
                    const prompt = item.detail ? `${item.title}\n${item.detail}` : item.title;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setText(prompt);
                          requestAnimationFrame(() => inputRef.current?.focus());
                        }}
                        className="flex w-full items-center gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left text-small text-text transition-colors hover:border-border-soft hover:bg-surface"
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border border-border-soft bg-surface text-muted">
                          <Sparkles size={11} aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{item.title}</span>
                        {item.identifier && (
                          <span className="shrink-0 font-mono text-caption text-faint">{item.identifier}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5" data-testid="agent-starter-prompts">
                  {starters.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => {
                        setText(prompt);
                        requestAnimationFrame(() => inputRef.current?.focus());
                      }}
                      className="inline-flex h-7 items-center rounded-lg border border-border bg-bg px-2.5 text-small text-muted transition-[color,background-color,border-color,scale] duration-120 ease-out hover:border-border-strong hover:bg-surface hover:text-text active:scale-[0.98]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )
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
  memories = [],
  openSuggestions = [],
  threads,
  hasMoreThreads = false,
  active,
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
  memories?: InspectorMemoryItem[];
  openSuggestions?: Suggestion[];
  threads: AgentThread[];
  hasMoreThreads?: boolean;
  active: AgentThreadDetail | null;
}) {
  const t = useT();
  const router = useRouter();
  const [localSkills, setLocalSkills] = useState<AgentSkill[] | null>(null);
  const skills = localSkills ?? initialSkills;
  const refreshSkills = useCallback(async (signal?: AbortSignal) => {
    if (!loadLocalSkills) return;
    try {
      const result = await readJson(`/api/internal/${workspaceId}/agent/choices?skills=1`,
        (data): data is { skills: AgentSkill[] } => !!data && typeof data === "object" && "skills" in data && Array.isArray(data.skills),
        signal);
      if (!signal?.aborted) setLocalSkills(result.skills);
    } catch { /* The existing composer need not wait for optional skills. */ }
  }, [loadLocalSkills, workspaceId]);
  useEffect(() => {
    const controller = new AbortController();
    void refreshSkills(controller.signal);
    return () => controller.abort();
  }, [refreshSkills]);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // This component stays mounted across threads, so New chat would come back still busy.
  if (starting && active) setStarting(false);
  const [drawer, setDrawer] = useState(false);
  const [runningThreadId, setRunningThreadId] = useState<string | null>(null);
  const {scope}=useUI();
  const [sidebarClosed,setSidebarClosed]=useStoredJson(`tacos.agent.sidebar.closed.${scope}`,false);
  const [inspectorPref, setInspectorPref] = useStoredJson<boolean | null>(`tacos.agent.inspector.open.${scope}`, null);
  const [wideWindow, setWideWindow] = useState(false);
  useEffect(() => {
    const check = () => setWideWindow(window.innerWidth >= 1240);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  const inspectorOpen = inspectorPref ?? wideWindow;
  const toggleInspector = useCallback(() => {
    setInspectorPref((prev) => !(prev ?? (typeof window !== "undefined" && window.innerWidth >= 1240)));
  }, [setInspectorPref]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleInspector();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleInspector]);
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
      setStartError("Could not reach the server. Reload the window and try again.");
      startingRef.current = false;
      setStarting(false);
      return false;
    }
    if (!result.ok) {
      setStartError(result.error);
      startingRef.current = false;
      setStarting(false);
      return false;
    }
    // The first turn has to survive the navigation into the new thread, so it waits
    // here for Conversation to pick up on mount.
    try {
      sessionStorage.setItem(
        `tacos:agent:pending:${result.data.id}`,
        JSON.stringify({ text, attachments })
      );
    } catch {
      setStartError("Could not save. Retry.");
      startingRef.current = false;
      setStarting(false);
      return false;
    }
    startingRef.current = false;
    router.push(`/${workspaceId}/agent?thread=${result.data.id}`);
    router.refresh();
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
                <span className="font-medium text-text">{option.label}</span>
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
    <div className="relative @container flex h-full min-h-0 w-full bg-bg">
      {!sidebarClosed && <ThreadSidebar onCollapse={() => setSidebarClosed(true)}
        workspaceId={workspaceId}
        threads={threads}
        hasMoreThreads={hasMoreThreads}
        projects={projects}
        engines={[...engines, ...notSetUp]}
        activeEngine={active?.engine ?? draftEngine}
        activeId={active?.id}
        runningThreadId={runningThreadId}
        myAgent={myAgent}
        rowStates={rowStates}
        onNavigate={() => setDrawer(false)}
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
              threads={threads}
              hasMoreThreads={hasMoreThreads}
              projects={projects}
              engines={[...engines, ...notSetUp]}
              activeEngine={active?.engine ?? draftEngine}
              activeId={active?.id}
              runningThreadId={runningThreadId}
              myAgent={myAgent}
              rowStates={rowStates}
              variant="drawer"
              onNavigate={() => setDrawer(false)}
            />
          </div>
        </div>
      )}

      <section className="@container flex min-w-0 flex-1 flex-col" aria-label={t("My agent")}>
        {active ? (
          // Keyed by thread so switching conversations starts from that thread's own state
          // instead of carrying the previous one's messages across.
          // New chat leaves the open thread. Start on the empty composer creates a new session id.
          <Conversation
            key={active.id}
            workspaceId={workspaceId}
            viewerId={viewerId}
            active={active}
            projects={projects}
            pages={pages}
            memories={memories}
            myAgent={myAgent}
            options={options}
            modelsByEngine={modelsByEngine}
            skills={skills}
            codexDefault={codexDefault}
            defaultEngine={defaultEngine}
            codexReady={codexReady}
            view={activeView}
            engines={[...engines, ...notSetUp]}
            agentEngine={myAgent.engine}
            serverMode={serverMode}
            sidebarClosed={sidebarClosed}
            inspectorOpen={inspectorOpen}
            onToggleInspector={toggleInspector}
            onCloseInspector={() => setInspectorPref(false)}
            onShowSidebar={() => setSidebarClosed(false)}
            onOpenSidebar={() => setDrawer(true)}
            onBusyChange={(isBusy) => setRunningThreadId((current) => isBusy ? active.id : current === active.id ? null : current)}
            onNew={() => router.push(`/${workspaceId}/agent`)}
          />
        ) : (
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <header className="relative flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border px-4 max-[600px]:h-11 max-[600px]:px-3">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDrawer(true)}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]:hidden"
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
                      className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]:flex"
                      title={t("Show conversations")}
                      aria-label={t("Show conversations")}
                    >
                      <PanelLeft size={15} />
                    </button>
                  )}
                  <h1 className="truncate text-body font-semibold text-text">{t(draftTemporary ? "Temporary chat" : "New chat")}</h1>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className="hidden h-6 items-center gap-1.5 rounded-full border border-border bg-surface px-2 text-caption text-muted @[460px]:inline-flex"
                    title={myAgent.device ? (myAgent.online ? t("On your {device}", { device: t(myAgent.device) }) : t("Your {device} is offline", { device: t(myAgent.device) })) : t("This computer")}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${draftEngine === "api" || myAgent.online ? "bg-[#22a06b]" : "bg-[#d0d0d0]"}`} aria-hidden />
                    <span>{draftEngine === "api" ? t("The server") : myAgent.device ? t("Your {device}", { device: t(myAgent.device) }) : t("This computer")}</span>
                  </span>
                  <button
                    type="button"
                    onClick={toggleInspector}
                    data-testid="my-agent-inspector-toggle"
                    title={t(inspectorOpen ? "Hide context panel" : "Show context panel")}
                    aria-label={t(inspectorOpen ? "Hide context panel" : "Show context panel")}
                    aria-pressed={inspectorOpen}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${inspectorOpen ? "bg-elevated text-text" : "text-muted hover:bg-elevated hover:text-text"}`}
                  >
                    <PanelRight size={15} />
                  </button>
                </div>
              </header>
              <StartComposer
                projects={projects}
                engines={[...engines, ...notSetUp]}
                agentEngine={myAgent.engine}
                models={modelsByEngine[draftEngine] ?? []}
                defaultModel={modelPref(draftEngine).model}
                skills={skills}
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
                onTemporary={setDraftTemporary}
                onEngine={chooseEngine}
                workspaceId={workspaceId}
                serverMode={serverMode}
                onStart={start}
              />
            </div>
            {inspectorOpen && (
              <div className="hidden h-full shrink-0 @[820px]:flex">
                <AgentInspector
                  workspaceId={workspaceId}
                  myAgent={myAgent}
                  engine={draftEngine}
                  modelLabel={[
                    t(HARNESS_LABEL[draftEngine] ?? draftEngine),
                    draftModel
                      ? (draftEngine === "codex" && !draftModel.includes("/")
                          ? prettyModel(draftModel.replace(/^gpt-/i, "GPT-").replace(/\b[a-z]/g, (c) => c.toUpperCase()))
                          : draftModel)
                      : null,
                  ].filter(Boolean).join(" · ")}
                  approval={draftApproval}
                  temporary={draftTemporary}
                  busy={starting}
                  contextTokens={0}
                  messageCount={0}
                  threadId={null}
                  project={projects.find((p) => p.id === draftProject) ?? null}
                  activeView={null}
                  steps={[]}
                  pages={pages}
                  memories={memories}
                  subscriptionSlot={draftEngine !== "api" ? <ComposerSubscription workspaceId={workspaceId} engine={draftEngine} inline /> : null}
                  onClose={() => setInspectorPref(false)}
                />
              </div>
            )}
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
  active: initialActive,
  projects,
  pages = [],
  memories = [],
  myAgent,
  modelsByEngine,
  skills,
  codexDefault,
  defaultEngine,
  sidebarClosed = false,
  inspectorOpen = false,
  onToggleInspector,
  onCloseInspector,
  onShowSidebar,
  onOpenSidebar,
  onBusyChange,
  onNew,
  view,
  engines,
  agentEngine,
  serverMode = false,
}: {
  workspaceId: string;
  viewerId: string;
  active: AgentThreadDetail;
  /** design-final p04/02–04: what this conversation is (a task run, a proactive check, a chat). */
  view: MyAgentThreadView | null;
  /** Every harness for the chip's menu, ready or not. */
  engines: AgentHarnessOption[];
  agentEngine: string;
  serverMode?: boolean;
  projects: ProjectOption[];
  pages?: InspectorPageRef[];
  memories?: InspectorMemoryItem[];
  myAgent: MyAgentHeader;
  options: AgentHarnessOption[];
  modelsByEngine: ModelsByEngine;
  skills: AgentSkill[];
  codexDefault: { model: string; effort: string };
  defaultEngine: AgentEngineId;
  codexReady: boolean;
  sidebarClosed?: boolean;
  inspectorOpen?: boolean;
  onToggleInspector?: () => void;
  onCloseInspector?: () => void;
  onShowSidebar?: () => void;
  onOpenSidebar: () => void;
  onBusyChange?: (busy: boolean) => void;
  onNew: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [sharedSnapshot, setSharedSnapshot] = useState<AgentThreadDetail | null>(null);
  const [sharedUnavailable, setSharedUnavailable] = useState(false);
  const active = sharedSnapshot && sharedSnapshot.updatedAt >= initialActive.updatedAt
    ? { ...initialActive, messages: sharedSnapshot.messages, historyCursor: sharedSnapshot.historyCursor,
      turnUserId: sharedSnapshot.turnUserId, turnUserName: sharedSnapshot.turnUserName, contextChars: sharedSnapshot.contextChars }
    : initialActive;
  const [{messages,historyCursor,restore:historyRestore},setHistory] = useState(()=>({messages:toUi(active),historyCursor:active.historyCursor??null,restore:null as {beforeHeight:number}|null}));
  const setMessages=useCallback((update:UiMessage[]|((previous:UiMessage[])=>UiMessage[]))=>setHistory(previous=>({...previous,messages:typeof update==="function"?update(previous.messages):update})),[]);
  const [liveMessage,setLiveMessage]=useState<UiMessage|null>(null);
  const liveMessageRef=useRef<UiMessage|null>(null);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const loadHistory=async()=>{if(!historyCursor||loadingHistory)return;setLoadingHistory(true);const beforeHeight=chatScroll.current?.scrollHeight??0,firstId=messages[0]?.id;setFollow(false);try{const result=await loadAgentHistoryAction(workspaceId,active.id,historyCursor);if(!result.ok){setError(result.error);return;}setHistory(previous=>{if(previous.historyCursor!==historyCursor||previous.messages[0]?.id!==firstId)return previous;const ids=new Set(previous.messages.map(row=>row.id));return {messages:[...toUi(result.data).filter(row=>!ids.has(row.id)),...previous.messages],historyCursor:result.data.historyCursor??null,restore:{beforeHeight}};});}catch(error){setError(error instanceof Error?error.message:"Could not load messages. Retry.");}finally{setLoadingHistory(false);}};
  const {confirm,toast}=useUI();
  const [failedAccepted,setFailedAccepted]=useDraft("agent-failed-accepted",active.id,false);
  const [failedText,setFailedText]=useDraft<string|null>("agent-failed-turn",active.id,null);
  const [failedAttachments,setFailedAttachments]=useDraft<AgentAttachment[]>("agent-failed-attachments",active.id,[]);
  const [follow,setFollow]=useState(true);
  const running=useRef(false),chatScroll=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(!historyRestore)return;const frame=requestAnimationFrame(()=>{if(chatScroll.current)chatScroll.current.scrollTop+=chatScroll.current.scrollHeight-historyRestore.beforeHeight;});return()=>cancelAnimationFrame(frame);},[historyRestore]);
  const [input, setInput] = useDraft("agent", active.id, "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    onBusyChange?.(busy);
    return () => { onBusyChange?.(false); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, active.id]);
  // Messages sent while a turn runs wait here and go out one by one once it ends, as in Codex.
  const [queued, setQueued] = useState<{ key: number; text: string; attachments: AgentAttachment[] }[]>([]);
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

  const [approvals, setApprovals] = useState<AgentApprovalCard[]>([]);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const approvalInFlight = useRef(new Set<string>());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abort.current?.abort();
    };
  }, []);
  const approval = approvals[0] ?? null;
  const [error, setError] = useState<string | null>(null);
  const [forkBusy, setForkBusy] = useState<string | null>(null);
  const turnTaken =
    active.visibility === "shared" && Boolean(active.turnUserId) && active.turnUserId !== viewerId;
  // #79: a rough context meter. It warns before the API loop folds older turns into its
  // stored summary; it is not a limit and never blocks a turn.
  const contextTokens = Math.round(active.contextChars / 4);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const pendingSent = useRef(false);

  useEffect(() => {
    const shared = initialActive.visibility === "shared";
    let revision = JSON.stringify([initialActive.updatedAt, initialActive.turnUserId]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | null = null;
    let stopped = false;
    const poll = async () => {
      if (stopped || request || document.hidden) return;
      if (running.current) { if (shared) timer = setTimeout(poll, SHARED_TURN_POLL_MS); return; }
      const current = new AbortController();
      request = current;
      const timeout = setTimeout(() => current.abort(), 10_000);
      try {
        const response = await fetch(`/api/internal/${workspaceId}/agent/threads/${initialActive.id}/sync?since=${encodeURIComponent(revision)}`,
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
          if (data.detail?.id === initialActive.id && !running.current) setSharedSnapshot(data.detail);
        }
      } catch { /* Retry in the foreground; keep the last confirmed messages and lock. */ }
      finally {
        clearTimeout(timeout);
        request = null;
        if (shared && !stopped && !document.hidden) timer = setTimeout(poll, SHARED_TURN_POLL_MS);
      }
    };
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.hidden) request?.abort();
      else if (!request) void poll();
    };
    if (shared) timer = setTimeout(poll, SHARED_TURN_POLL_MS);
    const onLive = (event: Event) => {
      const domains = (event as CustomEvent<{ domains?: string[] | null }>).detail?.domains;
      if (domains && !domains.includes("threads") && !domains.includes("permissions")) return;
      if (request || document.hidden) return;
      clearTimeout(timer);
      void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(LIVE_EVENT, onLive);
    return () => {
      stopped = true;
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
    if (followRef.current) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, liveMessage, approval]);

  const stepIndexes=useRef(new WeakMap<AgentStepFrame[],Map<string,number>>());
  const patchQueue=useRef<((message:UiMessage)=>UiMessage)[]>([]),patchFrame=useRef(0);
  const flushPatches=()=>{cancelAnimationFrame(patchFrame.current);patchFrame.current=0;const patches=patchQueue.current;patchQueue.current=[];if(!patches.length)return;const last=liveMessageRef.current;if(!last)return;const next=patches.reduce((message,patch)=>patch(message),last);liveMessageRef.current=next;setLiveMessage(next);};
  useEffect(()=>()=>cancelAnimationFrame(patchFrame.current),[]);
  function patchLastAssistant(patch:(message:UiMessage)=>UiMessage){patchQueue.current.push(patch);if(!patchFrame.current)patchFrame.current=requestAnimationFrame(flushPatches);}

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

  async function send(text: string, attachments: AgentAttachment[] = []) {
    const message = text.trim();
    if ((!message && attachments.length === 0) || running.current || turnTaken || sharedUnavailable) return;
    running.current=true;setFollow(true);
    // The message is in the conversation now, so the box empties right away. A failed turn
    // offers "Edit failed message" to bring it back.
    setInput(current=>current.trim()===message?"":current);
    setError(null);
    setApprovals([]);
    setBusy(true);
    const startedAt = Date.now();
    setMessages((prev) => [
      ...prev,
      {
        id: `local-${startedAt}`,
        role: "user",
        content: messageWithAttachments(message, attachments),
        steps: [],
      },
    ]);
    const initial: UiMessage = { id: `streaming-${startedAt}`, role: "assistant", content: "", engine, steps: [] };
    liveMessageRef.current = initial;
    setLiveMessage(initial);
    const controller = new AbortController();
    abort.current = controller;
    let accepted = false;
    let turnFailed = false;
    try {
      await streamAiEdit(
        {
          workspaceId,
          action: "agent",
          threadId: active.id,
          engine,
          model,
          effort,
          text: message,
          attachments: attachments.length ? attachments.map((file) => file.id) : undefined,
        },
        (delta) => { if (!accepted) {accepted=true;setInput(current=>current.trim()===message?"":current);} patchLastAssistant((last) => ({ ...last, content: last.content + delta })); },
        controller.signal,
        (frame) => {
          if (!accepted) {accepted=true;setInput(current=>current.trim()===message?"":current);}
          if (frame.type === "step") {
            patchLastAssistant((last) => {
              const key = frame.step.key || `${frame.step.kind}|${frame.step.title}`;
              let indexes=stepIndexes.current.get(last.steps);if(!indexes){indexes=new Map(last.steps.map((step,index)=>[step.key,index]));stepIndexes.current.set(last.steps,indexes);}
              const existing = indexes.get(key)??-1;
              if (existing < 0){const steps=[...last.steps,frame.step];const extended=new Map(indexes);extended.set(key,steps.length-1);stepIndexes.current.set(steps,extended);return {...last,steps};}
              const steps = [...last.steps];
              steps[existing] = { ...steps[existing], ...frame.step };stepIndexes.current.set(steps,indexes);
              return { ...last, steps };
            });
          } else if (frame.type === "approval") {
            if (mountedRef.current) {
              setApprovals((queue) =>
                queue.some((item) => item.requestId === frame.request.requestId)
                  ? queue
                  : [...queue, frame.request]
              );
            }
          } else if (frame.type === "approval_done") {
            if (mountedRef.current) {
              setApprovals((queue) => queue.filter((item) => item.requestId !== frame.requestId));
            }
          }
        }
      );
      setInput(current=>current.trim()===message?"":current);setFailedText(null);setFailedAttachments([]);setFailedAccepted(false);
    } catch (err) {
      turnFailed = true;
      flushPatches();
      setFailedText(message);setFailedAttachments(attachments);setFailedAccepted(accepted);
      const aborted = err instanceof Error && err.name === "AbortError";
      if (aborted) setError(t("The turn was cancelled."));
      else if (err instanceof Error) setError(err.message);
      else setError(t("The agent could not answer"));
    } finally {
      flushPatches();
      const final=liveMessageRef.current;
      if(final){
        const settled={...final,steps:final.steps.map(step=>step.status==="running"?{...step,status:turnFailed?"error" as const:"done" as const}:step)};
        if(settled.content.trim()||settled.steps.length)setMessages(previous=>[...previous,settled]);
      }
      liveMessageRef.current=null;
      abort.current = null;
      running.current=false;
      if (mountedRef.current) {
        setLiveMessage(null);
        setBusy(false);
        setApprovals([]);
        router.refresh();
        box.current?.focus();
      }
    }
  }

  function submit(text: string, attachments: AgentAttachment[]) {
    if (!running.current) return void send(text, attachments);
    setQueued((list) => [...list, { key: Date.now() + Math.random(), text: text.trim(), attachments }]);
    setInput("");
    return true;
  }
  // The next queued message goes out when a turn ends well. A stopped or failed turn keeps
  // the queue so nothing runs on top of a result nobody has looked at.
  useEffect(() => {
    if (busy || running.current || turnTaken || failedText !== null || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    void send(next.text, next.attachments);
    // send is recreated each render; the queue and busy flags decide when to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, queued, turnTaken, failedText]);

  // A conversation created from the empty-state composer hands its first message over in
  // sessionStorage: creating the thread navigates away from the component that typed it.
  useEffect(() => {
    if (pendingSent.current) return;
    pendingSent.current = true;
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
    if (pendingText.trim() || pendingAttachments.length) void send(pendingText, pendingAttachments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        if (mountedRef.current) {
          if (response.status === 404) {
            setApprovals((queue) => queue.filter((item) => item.requestId !== requestId));
          } else {
            setError(payload?.error ?? "Could not send the answer");
          }
        }
        return;
      }
      if (mountedRef.current) {
        setApprovals((queue) => queue.filter((item) => item.requestId !== requestId));
      }
    } catch {
      if (mountedRef.current) setError("Could not send the answer");
    } finally {
      approvalInFlight.current.delete(requestId);
      if (mountedRef.current) setApprovalBusy(approvalInFlight.current.size > 0);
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
  const allSteps = useMemo(
    () => [...messages.flatMap((m) => m.steps), ...(liveMessage?.steps ?? [])],
    [messages, liveMessage]
  );
  const activeProject = useMemo(
    () => projects.find((p) => p.id === active.projectId) ?? null,
    [projects, active.projectId]
  );
  const modelSummaryLabel = useMemo(() => {
    const list = modelsByEngine[engine] ?? [];
    const picked = list.find((item) => item.slug === model);
    const engineLabel = t(engines.find((e) => e.id === engine)?.label ?? HARNESS_LABEL[engine] ?? engine);
    const fmtModel = picked
      ? (engine === "codex" && !picked.slug.includes("/") ? prettyModel(picked.label) : picked.label)
      : model
        ? (engine === "codex" && !model.includes("/") ? prettyModel(model.replace(/^gpt-/i, "GPT-").replace(/\b[a-z]/g, (c) => c.toUpperCase())) : model)
        : null;
    const effortMap: Record<string, string> = {
      low: t("Low"),
      medium: t("Medium"),
      high: t("High"),
      xhigh: t("Extra high"),
      max: t("Extra high"),
    };
    const pickedEffort = picked?.efforts.find((l) => l.id === effort)?.label;
    const fmtEffort = pickedEffort ? t(pickedEffort) : effort ? (effortMap[effort.toLowerCase()] ?? t(effort)) : null;
    return [engineLabel, fmtModel, fmtEffort].filter(Boolean).join(" · ");
  }, [modelsByEngine, engine, model, effort, engines, t]);
  const [activeTurnIdx, setActiveTurnIdx] = useState(0);
  const scrollToMessageIndex = useCallback((idx: number) => {
    const nodes = chatScroll.current?.querySelectorAll("[data-turn-anchor]");
    const target = nodes?.[idx] as HTMLElement | undefined;
    if (target) {
      setFollow(false);
      setActiveTurnIdx(idx);
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);
  const threadTitle =
    view?.kind === "task" && view.taskTitle
      ? view.taskTitle
      : view?.kind === "proactive"
        ? formatPersonalAutomationTitle(active.title, t) || t("Untitled conversation")
        : active.title || t("Untitled conversation");
  const isApi = engine === "api";
  const hostOnline = isApi || myAgent.online;
  const hostLabel = isApi
    ? t("The server")
    : myAgent.device
      ? t("Your {device}", { device: t(myAgent.device) })
      : t("This computer");
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={`relative flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border max-[600px]:h-auto max-[600px]:min-h-11 max-[600px]:flex-wrap max-[600px]:py-2 ${HEADER_INSET}`}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-small text-muted">
          <button
            type="button"
            onClick={onOpenSidebar}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]:hidden max-[600px]:order-last"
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
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text @[640px]:flex"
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
          <h1 className="min-w-0 truncate text-body font-semibold text-text max-[600px]:flex-1 max-[600px]:text-lead" title={threadTitle}>
            {threadTitle}
          </h1>
          {view?.kind === "task" && view.identifier && (
            <Link href={`/${workspaceId}/issue/${view.identifier}`} data-testid="run-task-chip" className="ml-1.5 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[6px] border border-border px-2 text-meta tabular-nums text-muted hover:bg-elevated max-[600px]:hidden">
              {view.taskStatus && <StatusIcon status={view.taskStatus as Status} size={11} />}
              {view.identifier}
              {active.projectName && <span className="text-text">{active.projectName}</span>}
            </Link>
          )}
          {view?.kind === "task" && view.run && <RunState run={view.run} />}
          {view?.kind === "proactive" && (
            <span className="ml-1.5 flex shrink-0 items-center gap-1 text-small text-muted" data-testid="proactive-state">
              <Sparkles size={13} aria-hidden /> {t("Proactive")} · {t("read only")} · <span suppressHydrationWarning>{clock(view.run?.startedAt ?? active.createdAt)}</span>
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
          <span
            className="hidden h-6 items-center gap-1.5 rounded-full border border-border bg-surface px-2 text-caption text-muted @[560px]:inline-flex"
            title={hostOnline ? hostLabel : t("{place} · offline", { place: hostLabel })}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${hostOnline ? "bg-[#22a06b]" : "bg-[#d0d0d0]"}`} aria-hidden />
            <span>{hostLabel}</span>
          </span>
          {onToggleInspector && (
            <button
              type="button"
              onClick={onToggleInspector}
              data-testid="my-agent-inspector-toggle"
              title={t(inspectorOpen ? "Hide context panel" : "Show context panel")}
              aria-label={t(inspectorOpen ? "Hide context panel" : "Show context panel")}
              aria-pressed={inspectorOpen}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${inspectorOpen ? "bg-elevated text-text" : "text-muted hover:bg-elevated hover:text-text"}`}
            >
              <PanelRight size={15} />
            </button>
          )}
          <ThreadMenu
            workspaceId={workspaceId}
            thread={active}
            projects={projects}
            headerItems={messages.length > 0 ? (close) => (
              <>
                <MenuItem disabled={busy || forkBusy !== null} onSelect={() => { close(); void forkAt(messages[messages.length - 1].id); }}>
                  <GitBranch size={13} aria-hidden /> {t("Open a copy")}
                </MenuItem>
                <div className="my-1 h-px bg-border" />
              </>
            ) : undefined}
          />
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
      <div ref={chatScroll} onScroll={(e) => {
        const element = e.currentTarget;
        const scrolledUp = element.scrollTop < lastScrollTopRef.current - 4;
        lastScrollTopRef.current = element.scrollTop;
        const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
        if (scrolledUp && !atBottom) setFollow(false);
        else if (atBottom) setFollow(true);
      }} className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="px-[clamp(16px,4cqw,32px)]">
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 pb-8 pt-6 max-[600px]:gap-3 max-[600px]:pb-4 max-[600px]:pt-3.5">
          {messages.length === 0 && (
            <div className="pt-16 text-center">
              <h1 className="text-display font-semibold text-text">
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
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors bg-bg text-text hover:bg-active"
                  >
                    {t(suggestion)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {historyCursor&&<button disabled={loadingHistory} onClick={()=>void loadHistory()} className="text-small text-muted">{t(loadingHistory?"Loading…":"Load earlier messages")}</button>}
          <MessageList messages={messages} live={false} visibility={active.visibility} forkBusy={forkBusy} workspaceId={workspaceId} threadId={active.id} busy={busy} pages={pages} onFork={forkAt} onEdit={editMessage} onCopy={toast}
            system={historyCursor ? undefined : view?.kind === "task" && view.identifier
              ? <><User size={13} aria-hidden />{t("You assigned {task} to My agent", { task: view.identifier })} · <span suppressHydrationWarning>{clock(active.createdAt)}</span></>
              : view?.kind === "proactive" ? <><Sparkles size={13} aria-hidden />{messages[0]?.content}</> : undefined}/>
          {switchPending && answering !== lastReplyEngine && !liveMessage && <PendingHarnessDivider engine={answering} model={model} preview={preview} />}
          {liveMessage&&<MessageList messages={[liveMessage]} live visibility={active.visibility} forkBusy={forkBusy} workspaceId={workspaceId} threadId={active.id} busy={busy} pages={pages} onFork={forkAt} onEdit={editMessage} onCopy={toast}/>}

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

      {/* Conductor-style subtle vertical minimap when a thread has multiple turns */}
      {messages.length >= 2 && (
        <div
          aria-label={t("Jump to message")}
          className="hidden w-5 shrink-0 flex-col items-center justify-center gap-1.5 pr-1.5 select-none @[520px]:flex"
        >
          {messages.slice(-24).map((msg, i) => {
            const actualIndex = Math.max(0, messages.length - 24) + i;
            const isCurrent = actualIndex === activeTurnIdx || (follow && actualIndex === messages.length - 1);
            return (
              <button
                key={msg.id}
                type="button"
                onClick={() => scrollToMessageIndex(actualIndex)}
                title={msg.role === "user" ? splitAttachments(msg.content).text.slice(0, 60) : t("Assistant reply")}
                className={`h-[2px] rounded-full transition-all ${
                  isCurrent ? "w-3 bg-text" : msg.role === "user" ? "w-2 bg-border-strong hover:w-3 hover:bg-muted" : "w-1.5 bg-border hover:w-2.5 hover:bg-muted"
                }`}
              />
            );
          })}
        </div>
      )}
      </div>

      <div className="shrink-0 px-[clamp(16px,4cqw,32px)] pb-4 pt-1 max-[600px]:border-t max-[600px]:border-border max-[600px]:py-2">
        <div className="mx-auto w-full max-w-[680px]">
          {!follow&&<button className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small mb-2 border border-border bg-bg text-text hover:bg-active" onClick={()=>{setFollow(true);bottom.current?.scrollIntoView({block:"end"});}}>{t("Jump to latest")}</button>}
          {turnTaken && active.turnUserName && (
            <p className="mb-2 rounded-md border border-border bg-surface px-3 py-2 text-small text-text" data-testid="shared-turn-lock">
              {interpolate(t("{name} is using this conversation"), { name: active.turnUserName })}
            </p>
          )}
          {sharedUnavailable && <TurnError error={t("Conversation not found")} />}
          {error && !messages.at(-1)?.steps.some((step) => step.status === "error" && step.title === "Agent turn failed") && (
            <TurnError error={error} />
          )}
          {failedText !== null && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5 text-small" data-testid="failed-turn-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => { setInput(failedText); setFailedText(null); setFailedAttachments([]); setFailedAccepted(false); box.current?.focus(); }}
                className="inline-flex h-7 items-center rounded-lg border border-border bg-bg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text disabled:opacity-50"
              >
                {t("Edit failed message")}
              </button>
              {failedAttachments.length > 0 && (
                <span className="text-caption text-faint">{failedAttachments.map((file) => file.name).join(", ")}</span>
              )}
              {!failedAccepted ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void (async () => {
                    if (await confirm(t("Send this request again?"), { body: t("Check the conversation first; the previous request may already have run."), action: t("Send again"), tone: "primary" })) {
                      await send(failedText, failedAttachments);
                    }
                  })()}
                  className="inline-flex h-7 items-center rounded-lg border border-border bg-bg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text disabled:opacity-50"
                >
                  {t("Retry")}
                </button>
              ) : (
                <span className="text-caption text-faint">{t("The request started. Review its results before sending another request.")}</span>
              )}
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(failedText).then(() => toast(t("Copied"))).catch(() => toast(t("Could not copy")))}
                className="inline-flex h-7 items-center rounded-lg border border-border bg-bg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text"
              >
                {t("Copy")}
              </button>
              <button
                type="button"
                aria-label={t("Dismiss")}
                onClick={() => { setFailedText(null); setFailedAttachments([]); setFailedAccepted(false); setError(null); }}
                className="ml-auto grid size-7 place-items-center rounded-lg text-faint transition-colors hover:bg-active hover:text-text"
              >
                <X size={13} aria-hidden />
              </button>
            </div>
          )}
          {queued.length > 0 && (
            <div className="mb-2 flex flex-col gap-1" data-testid="queued-messages">
              {queued.map((item) => (
                <div key={item.key} className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-small">
                  <span className="shrink-0 text-faint">{t(failedText !== null ? "Waiting" : "Queued")}</span>
                  <span className="min-w-0 flex-1 truncate text-text">{messageWithAttachments(item.text, item.attachments)}</span>
                  {failedText !== null && !busy && (
                    <button
                      className="shrink-0 text-muted hover:text-text"
                      onClick={() => {
                        setQueued((list) => list.filter((entry) => entry.key !== item.key));
                        setFailedText(null);
                        void send(item.text, item.attachments);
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
            onStop={() => abort.current?.abort()}
            placeholder={steerable ? t("Add an instruction to this run, e.g. “Also test revoked keys”") : t("Message My agent")}
            inputRef={box}
            onNew={onNew}
            skills={engine === "codex" && !steerable ? skills : []}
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
                <div data-agent-composer-project className="min-w-0">
                  {active.mine ? (
                    <ProjectChip projects={projects} value={active.projectId} onChange={(projectId) => void changeProject(projectId)} disabled={busy} />
                  ) : (
                    <span className="flex min-w-0 items-center gap-1.5 px-1 text-small text-muted">
                      <Folder size={13} className="shrink-0" />
                      <span className="max-w-[150px] truncate">{active.projectName || t("No project")}</span>
                    </span>
                  )}
                </div>
                {active.temporary && (
                  <TemporaryToggle
                    value={active.temporary}
                    onChange={(next) => router.push(`/${workspaceId}/agent${next ? "?temporary=1" : ""}`)}
                  />
                )}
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
                <ContextRing contextChars={active.contextChars} />
              </>
            )}
          />
        </div>
      </div>
    </div>

    {/* Toggleable Right Context Inspector: docked on wide layouts, right-side sheet when opened on narrower screens */}
    {inspectorOpen && (
      <>
        <button
          type="button"
          aria-label={t("Hide context panel")}
          onClick={onCloseInspector}
          className="absolute inset-0 z-10 bg-black/10 @[820px]:hidden"
        />
        <div className="absolute inset-y-0 right-0 z-20 flex h-full shadow-lg @[820px]:static @[820px]:z-auto @[820px]:shadow-none">
          <AgentInspector
            workspaceId={workspaceId}
            myAgent={myAgent}
            engine={engine}
            modelLabel={modelSummaryLabel}
            approval={approvalMode}
            temporary={active.temporary}
            busy={busy}
            contextTokens={contextTokens}
            messageCount={messages.length}
            threadId={active.id}
            project={activeProject}
            activeView={view}
            steps={allSteps}
            pages={pages}
            memories={memories}
            subscriptionSlot={!isApi ? <ComposerSubscription workspaceId={workspaceId} engine={engine} inline /> : null}
            onClose={() => onCloseInspector?.()}
          />
        </div>
      </>
    )}
    </div>
  );
}

const MessageList=memo(function MessageList({messages,live,visibility,forkBusy,workspaceId,threadId,busy,pages=[],onFork,onEdit,onCopy,system}:{messages:UiMessage[];live:boolean;visibility:string;forkBusy:string|null;workspaceId:string;threadId:string;busy:boolean;pages?:InspectorPageRef[];onFork:(id:string)=>void;onEdit:(text:string)=>void;onCopy:(text:string)=>void;
 /** design-final p04/02–03: the first message of a task run or a proactive check, as one line. */
 system?:ReactNode}){
 const t=useT();
 const { openPage } = useUI();
 const stepContext = useMemo(() => ({ workspaceId, threadId }), [workspaceId, threadId]);
 const pageByLower = useMemo(() => {
   const map = new Map<string, InspectorPageRef>();
   for (const page of pages) {
     if (page.title.trim()) map.set(page.title.trim().toLowerCase(), page);
   }
   return map;
 }, [pages]);
 return <>{messages.map((message,index)=>{
            if (index === 0 && system && message.role === "user")
              return <p key={message.id} data-testid="thread-system-line" className="flex items-center justify-center gap-1.5 text-small text-muted">{system}</p>;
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
            // Real document artifacts touched by this assistant turn
            const touchedDocs: InspectorPageRef[] = [];
            if (message.role === "assistant" && !live && pages.length > 0 && message.steps.length > 0) {
              const seen = new Set<string>();
              for (const step of message.steps) {
                if (step.kind === "thinking") continue;
                const fmt = formatAgentStep(step, t);
                if ((fmt.iconKind === "read" || fmt.iconKind === "write") && fmt.target) {
                  const lower = fmt.target.trim().toLowerCase();
                  const hit =
                    pageByLower.get(lower) ??
                    pages.find((p) => p.title.trim() && (lower.includes(p.title.trim().toLowerCase()) || p.title.trim().toLowerCase().includes(lower)));
                  if (hit && !seen.has(hit.id)) {
                    seen.add(hit.id);
                    touchedDocs.push(hit);
                  }
                }
              }
            }
            return message.role === "user" ? (
              <Fragment key={message.id}>
              {message.harnessNote && <SavedHarnessDivider note={message.harnessNote} />}
              <div data-turn-anchor className="group/message flex flex-col items-end gap-1">
                {message.author && (
                  <span className="px-1 text-small text-faint" data-testid="message-author">
                    {message.author}
                  </span>
                )}
                <UserMessageBody content={message.content} bubbleClass={"max-w-[85%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl rounded-br-md bg-elevated px-3.5 py-2.5 text-prose leading-[1.62]"} />
                {sharedForkButton}
                <div className="flex items-center gap-3 text-meta text-faint opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100 [@media(hover:none)]:opacity-100">
                  {message.createdAt && <span suppressHydrationWarning className="tabular-nums">{clock(message.createdAt)}</span>}
                  <button type="button" disabled={busy} onClick={() => { onEdit(splitAttachments(message.content).text); }}>{t("Edit and resend")}</button>
                  <button type="button" onClick={() => void navigator.clipboard.writeText(message.content).then(() => onCopy(t("Copied"))).catch(() => onCopy(t("Could not copy")))}>{t("Copy")}</button>
                </div>
              </div>
              </Fragment>
            ) : (
              <div key={message.id} data-turn-anchor style={{contentVisibility:"auto",containIntrinsicSize:"auto 150px"}} className="group/assistant min-w-0 text-prose leading-[1.68] [&_strong]:font-semibold">
                {message.steps.length > 0 && <StepContext.Provider value={stepContext}><StepList steps={message.steps} live={live && index === messages.length - 1} /></StepContext.Provider>}
                {message.content ? (
                  <>
                    <Markdown source={message.content} prose />
                    {live && index === messages.length - 1 && <TurnStatus inline />}
                    {touchedDocs.length > 0 && (
                      <div className="mt-3 flex flex-col gap-1.5">
                        {touchedDocs.slice(0, 2).map((doc) => (
                          <div key={doc.id} className="flex items-center gap-2.5 rounded-[11px] border border-border bg-surface px-3 py-2 transition-colors hover:border-border-strong hover:bg-bg">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-bg text-muted">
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
                    {!live && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-meta tabular-nums text-faint">
                        {message.createdAt && <span suppressHydrationWarning>{clock(message.createdAt)}</span>}
                        <button
                          type="button"
                          title={t("Copy")}
                          aria-label={t("Copy")}
                          onClick={() => void navigator.clipboard.writeText(message.content).then(() => onCopy(t("Copied"))).catch(() => onCopy(t("Could not copy")))}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text"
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
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text disabled:opacity-40"
                          >
                            <GitBranch size={12} aria-hidden />
                          </button>
                        )}
                      </div>
                    )}
                  </>
                ) : live && index === messages.length - 1 ? (
                  <TurnStatus />
                ) : null}
                {message.steps.some((step) => /(^|\.)remember$/.test(step.title) && step.status === "done") && (
                  <StepContext.Provider value={stepContext}>
                    {message.steps.filter((step) => /(^|\.)remember$/.test(step.title) && step.status === "done").map((step) => <RememberCard key={step.key} step={step} />)}
                  </StepContext.Provider>
                )}
                {sharedForkButton}
              </div>
            );
})}</>;
});
