import type { AgentSkill, CodexModel } from "@/lib/ai-constants";
import type { RunSkill } from "@/lib/org/skills";
import type { DetectResult, HarnessId, SubscriptionInfo, TurnEvent, TurnPrompt } from "@/lib/harness/types";

// What travels between the server and a member's computer. Nothing here holds a model key.

export type RunnerCapabilities = {
  harnesses: DetectResult[];
  models: Partial<Record<HarnessId, CodexModel[]>>;
  skills: AgentSkill[];
  // Harnesses this person can run on their own APIs.
  keyed: HarnessId[];
  // Harnesses signed into their own subscription on this computer.
  signedIn?: HarnessId[];
  // The model that answers inline edits, when this computer has an API for them.
  editModel: string | null;
  codexDefaults?: { model: string; effort: string };
  /** node's os.platform(), so the agent page can say "on Alex's Mac" (design-final p23/01). */
  platform?: string;
  // #79: plan usage as this computer last read it. Only harnesses that report it appear.
  subscriptions?: Partial<Record<HarnessId, SubscriptionInfo>>;
  /** Per-harness native slash commands reported by this computer. */
  commands?: Partial<Record<HarnessId, import("@/lib/harness/types").HarnessCommand[]>>;
  /** Configured concurrent run slots on this computer (default 4, max 12). */
  maxConcurrentRuns?: number;
};

export type TurnPayload = {
  kind: "turn";
  harness: HarnessId;
  threadId: string;
  projectId: string;
  prompt: TurnPrompt;
  message: string;
  model: string;
  effort: string;
  approval: "ask" | "auto" | "full";
  autoApproveTools: string[];
  neverAutoApproveTools: string[];
  proxy: string;
  // A task handed to the Agent runs with nobody watching, so it gets longer than a chat turn.
  timeoutMs?: number;
  approvalWaitMs?: number;
  /** File bytes for the member runner to write into the turn folder before `openTurn`. */
  attachments?: { id: string; name: string }[];
  /** #79: the harness's own session for this thread, when one can be resumed. */
  nativeSessionId?: string | null;
  /** Plan item 22: the agent's mounted, turned-on skills as they were when this run started. */
  mountedSkills?: RunSkill[];
  /** Personal local machine skill slugs pinned as always-on by this user. */
  pinnedLocalSkills?: string[];
  /** Plan item 11: a run nobody watches stops when it is stuck (start, idle, tool clocks), not after a total time. */
  watchdog?: boolean;
  /** Plan item 11: a proactive run; TaCos refuses every write except the person's memory and suggestions. */
  readOnly?: boolean;
  /** True when answering inside a 2-party peer_agent thread (strictly work-only, no private docs/inbox/cross-workspace). */
  peerReply?: boolean;
  /** Optional explicit project allowlist enforced on the issued per-turn tool grant. */
  allowedProjectIds?: string[] | null;
  /** When false, private docs (shared = 0) are hidden from this run's tools. */
  allowPrivateDocs?: boolean;
  /** When false, tools cannot cross into other workspaces. */
  allowCrossWorkspace?: boolean;
  /** Dedicated host OS sandbox for shared-agent runs (personal = 0). */
  sharedSandbox?: import("@/lib/harness/sandbox").SharedAgentSandbox | null;
};

/** Plan item 11: a proactive run, queued by a wake-up. `beginProactive` swaps it for a TurnPayload. */
export type ProactivePayload = {
  kind: "proactive";
  harness: HarnessId;
  agentId: string;
  message: string;
};

/**
 * #79: a queued delegation. The server swaps it for a TurnPayload in `beginDelegation`
 * right before the computer runs it, so this only needs enough to find the task and agent.
 */
export type DelegationPayload = {
  kind: "delegation";
  harness: HarnessId;
  agentId: string;
  agentName: string;
  message: string;
};

/** A delegation that runs the built-in API loop on the server; never claimed by a runner. */
export type ApiDelegationPayload = {
  kind: "api-delegation";
  agentId: string;
  agentName: string;
  message: string;
  fallbackFrom?: string;
};

export type EditPayload = {
  kind: "edit";
  // "api" answers from this computer's API; a harness id borrows that CLI's login.
  engine: "api" | "codex" | "pi";
  messages: { role: string; content: string }[];
  prompt: { system: string; body: string };
  proxy: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean;
};

/** On a server, Install or Upgrade in Settings runs the harness's recipe on the member's own computer. */
export type HarnessRecipePayload = {
  kind: "harness-recipe";
  harness: HarnessId;
  mode: "install" | "upgrade";
};

/** On a server, Check for updates asks the member's own computer, where the harnesses and npm are. */
export type HarnessUpdatesPayload = {
  kind: "harness-updates";
  force: boolean;
};

/** On a server, skill operations (refresh/read/write/install) run on the member's own computer. */
export type SkillOpPayload =
  | { kind: "skill-op"; op: "refresh" }
  | { kind: "skill-op"; op: "read"; name: string }
  | { kind: "skill-op"; op: "write"; slug?: string; name: string; description: string; files: { path: string; body: string }[] }
  | { kind: "skill-op"; op: "install"; source: string; name?: string };

export type RunPayload = TurnPayload | EditPayload | DelegationPayload | ApiDelegationPayload | ProactivePayload | HarnessRecipePayload | HarnessUpdatesPayload | SkillOpPayload;

export type ClaimedRun = {
  id: string;
  workspaceId: string;
  payload: RunPayload;
  // Per-turn bearer token for the TaCos tools. Absent on an edit.
  toolToken?: string;
};

export type RunEvents = { runId: string; sequence?: number; events: TurnEvent[] };

export type ProjectMountConfig = {
  localPath: string;
  useGitWorktree?: boolean;
};

/** `~/.tacos/runner/config.json` on a member's computer. The only place that holds their keys. */
export type RunnerConfig = {
  endpoints: {
    id: string;
    label: string;
    baseUrl: string;
    apiKey: string;
    models: string[];
    anthropic?: boolean;
    anthropicUrl?: string;
    anthropicAuth?: import("@/lib/model-endpoint").AnthropicAuth;
    lastTest?: import("@/lib/model-endpoint").EndpointTest;
  }[];
  editProvider: string | null;
  editModel: string;
  proxy: string;
  /** Max concurrent runs on this computer (default 4, range 1–12). */
  maxConcurrentRuns?: number;
  /** Optional local directory mounts keyed by projectId, with optional git worktree isolation. */
  projectMounts?: Record<string, ProjectMountConfig>;
};
