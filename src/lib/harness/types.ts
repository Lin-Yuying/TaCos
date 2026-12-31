/** Multi-harness adapter contract (H-P1-05). Authority: docs/harness-contracts.md */
import type { CodexPhase } from "../codex-chat-timing";


export type HarnessId = "codex" | "claude" | "pi" | "dsh" | "opencode" | "codebuddy" | "agy" | "acp";

export type HarnessCommandSource = "tacos" | "rpc" | "native" | "prompt" | "custom" | "discovered";

export type HarnessCommand = {
  name: string;
  description: string;
  argumentHint?: string;
  source?: HarnessCommandSource;
};

export type ApprovalMode = "ask" | "auto" | "full";

export type DetectResult = {
  id: HarnessId;
  label: string;
  installed: boolean;
  binary: string | null;
  version: string | null;
  ready: boolean;
  error: string | null;
  hint: string | null;
};

export type ModelOption = {
  id: string;
  label: string;
  description?: string;
  defaultEffort?: string;
  efforts?: { id: string; label: string }[];
};

export type McpStdioConfig = {
  command: string;
  args: string[];
  env?: Record<string, string>;
};

export type ApprovalDecision = "allow" | "deny" | "allow_turn";

export type ApprovalRequest = {
  requestId: string;
  tool: string;
  message: string;
  description?: string;
  params?: unknown;
};

/** One person's model APIs for one turn: env vars to set, and the endpoints Pi should know about. */
export type HarnessKeys = {
  env: Record<string, string>;
  /** anthropic: the API speaks Anthropic's Messages format (model-endpoint.ts speaksAnthropic). */
  // `bearer`: Claude Code sends this key as ANTHROPIC_AUTH_TOKEN (OpenRouter, local servers).
  endpoints: { id: string; label: string; baseUrl: string; envVar: string; models: string[]; anthropic: boolean; bearer?: boolean }[];
};

export type TurnImage = { name: string; path: string; mime: string };

export type TurnPrompt = {
  system: string;
  body: string;
  /** What a resumed native session missed, then the new message (harness/continuity.ts). Used only when resuming. */
  resumeBody?: string;
};

export type TurnInput = {
  sessionId: string;
  cwd: string;
  prompt: TurnPrompt;
  markCodexPhase?: (phase: CodexPhase) => void;
  /** Local TaCos chat only: do not start desktop-only tools outside its task workspace. */
  isolateAmbientMcp?: boolean;
  /** Enforce read-only sandbox (e.g. proactive/read-only runs). */
  readOnly?: boolean;
  /** Dedicated OS-level sandbox for shared-agent runs (denies access to host personal files). */
  sharedSandbox?: import("./sandbox").SharedAgentSandbox | null;
  /** Attached images; each adapter hands them over in its own way. */
  images?: TurnImage[];
  model: string | null;
  effort?: string | null;
  approval: ApprovalMode;
  mcp?: McpStdioConfig | null;
  autoApproveTools?: string[];
  /** Delete tools never auto-approve, even when approval is Full (H-P3-19). */
  neverAutoApproveTools?: string[];
  skills?: { name: string; path: string }[];
  /** Plan item 22: folders of the skills mounted on the agent, written into `cwd` for this run. */
  skillDirs?: string[];
  isTurnApproved: () => boolean;
  /** Wait for the browser card after the adapter yields an approval event. */
  waitForApproval: (request: ApprovalRequest) => Promise<ApprovalDecision>;
  signal?: AbortSignal;
  proxy?: string;
  keys?: HarnessKeys | null;
  /** Replaces the adapter's five-minute limit on this turn. */
  timeoutMs?: number;
  /** #79: the harness's own session for this thread, when it has one to resume. */
  nativeSessionId?: string | null;
  /**
   * Plan item 12: the adapter hands over a way to add an instruction to the turn once the
   * harness says the turn started, and null when the turn ends. Harnesses that cannot take an
   * instruction mid-turn never call it.
   */
  onSteer?: (steer: ((text: string) => Promise<void>) | null) => void;
};

/** Tokens one turn reported. Observe-only: no limit reads this. */
export type TurnUsage = {
  /** Total input tokens across all LLM calls in this turn (cumulative for usage/billing). */
  inputTokens: number;
  outputTokens: number;
  /** Total cached input tokens across all LLM calls in this turn. */
  cachedTokens: number;
  reasoningTokens: number;
  /** Single-request input tokens of the final LLM call in this turn (= real context window occupancy). */
  contextTokens?: number;
  /** Cached input tokens of that final LLM call. */
  lastCachedTokens?: number;
};

export type TurnEvent =
  | { type: "delta"; text: string }
  | { type: "step"; id: string; kind?: "command" | "file" | "tool" | "info" | "thinking"; title: string; status: "running" | "done" | "error" | "denied"; detail?: string }
  | {
      type: "approval";
      requestId: string;
      tool: string;
      message: string;
      description?: string;
      params?: unknown;
    }
  | { type: "approval_done"; requestId: string; decision: ApprovalDecision }
  // #79: the harness's own session id, saved so the next turn resumes instead of replaying.
  | { type: "session"; id: string }
  // #79: token counts the adapter could read from its protocol.
  | { type: "usage"; usage: TurnUsage }
  // Per-harness dynamically discovered slash commands (ACP available_commands_update, Claude init, etc.)
  | { type: "commands"; commands: HarnessCommand[] }
  | { type: "error"; message: string }
  | { type: "done" };

/** One window of a subscription's rate limit, as the harness reports it. */
export type SubscriptionWindow = {
  id: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  /** ISO time the window resets, when reported. */
  resetsAt: string | null;
  windowMinutes: number | null;
};

/**
 * A harness's own subscription usage. `none` means it reports nothing: show that, never
 * estimate. Codex fills this from its app-server rate limits; the rest have no source.
 */
export type SubscriptionInfo = {
  source: "app-server" | "cli" | "none";
  plan: string | null;
  windows: SubscriptionWindow[];
  hint: string | null;
  checkedAt: string;
};

export type InstallResult = {
  ok: boolean;
  message: string;
  version?: string | null;
};

export type HarnessAdapter = {
  id: HarnessId;
  label: string;
  detect: () => DetectResult;
  listModels: () => Promise<ModelOption[]>;
  openTurn: (input: TurnInput) => AsyncIterable<TurnEvent>;
  install?: () => Promise<InstallResult>;
  upgrade?: () => Promise<InstallResult>;
  /** #79: plan usage, only for harnesses that actually report it. */
  subscription?: () => Promise<SubscriptionInfo>;
};

export type HarnessStatus = DetectResult & {
  enabled: boolean;
  allowApi?: boolean;
  customBinary?: string | null;
  subSignedIn?: boolean;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  updateCheckFailed?: boolean;
};

export type HarnessGate = {
  enabledReady: HarnessStatus[];
  /** design-final p04/06: harnesses that are on but not ready, listed as "Not set up". */
  enabledNotReady?: HarnessStatus[];
  anyReady: boolean;
  agentAllowed: boolean;
};

export type HarnessSettingsView = {
  /** The viewer's computer: every built-in harness, as that computer reports it. */
  rows: HarnessStatus[];
  /** The workspace switches, for every built-in harness whatever the viewer has installed. */
  gate: HarnessGate;
};

