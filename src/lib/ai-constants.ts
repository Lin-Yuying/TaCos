// Shared with client components: no database or node-only imports here.
export type ChannelTestView = {
  ok: boolean;
  ms: number | null;
  status?: number;
  model?: string;
  message: string;
};

export type EndpointTestView = {
  at: string;
  ok: boolean;
  ms: number | null;
  message: string;
  modelsCount?: number | null;
  modelTested?: string;
  staleModels?: string[];
  openai?: ChannelTestView;
  anthropic?: ChannelTestView;
};

export type ModelDiscoveryView = {
  models: string[];
  listed: boolean;
  anthropic: boolean;
  anthropicAuth: "api-key" | "bearer" | "";
  suggestedBaseUrl?: string;
  message?: string;
};

export type ModelTestView = {
  model: string;
  ok: boolean;
  ms: number | null;
  message: string;
  openai?: ChannelTestView;
  anthropic?: ChannelTestView;
};

export type ModelEndpointView = {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
  /** Speaks Anthropic's Messages format, so Claude Code can run on it. */
  anthropic: boolean;
  /** A separate Anthropic-format address, as Claude Code takes it; "" when there is none. */
  anthropicUrl: string;
  /** A model server on this computer saved without a key (Ollama, LM Studio). */
  local: boolean;
  lastTest: EndpointTestView | null;
  // Last few characters only: the full key never leaves the server.
  keyHint: string;
};

export type ModelKeysView = {
  endpoints: ModelEndpointView[];
  editProvider: string | null;
  editModel: string;
};

// One inline rewrite has to fit in a single answer, so anything past this length is the
// Agent's job instead. Shared with the panel so it can say so before the request.
export const AI_EDIT_CHAR_LIMIT = 8_000;

// "api" calls an OpenAI-compatible endpoint with the viewer's own key; the CLI engines
// borrow the ChatGPT / Pi login that already exists on this machine.
export type AiEngine = "api" | "codex" | "pi";
export type CliEngine = "codex" | "pi";
/** Agent composer CLI harness id. */
export type AgentHarnessId = "codex" | "claude" | "pi" | "dsh" | "opencode" | "codebuddy" | "agy" | "acp";
export const AGENT_HARNESS_IDS: AgentHarnessId[] = ["codex", "claude", "pi", "dsh", "opencode", "codebuddy", "agy", "acp"];
/** #79: the Agent composer can also run the built-in API loop. */
export type AgentEngineId = AgentHarnessId | "api";
export const AGENT_ENGINE_IDS: AgentEngineId[] = [...AGENT_HARNESS_IDS, "api"];

// The Agent tab reopens on whichever engine the user chose last. It lives in a cookie so
// the server can resolve the default and the chip never hydrates to a stale value.
export const ENGINE_COOKIE = "tacos_agent_engine";

export type CliEngineStatus = {
  engine: CliEngine;
  label: string;
  installed: boolean;
  signedIn: boolean;
  // Where the binary was found, for the settings page.
  binary: string | null;
  // Account or model the CLI reports, e.g. "ChatGPT" or "gpt-6-astra".
  account: string | null;
  model: string | null;
  // What to do next when the engine cannot be used yet.
  hint: string | null;
};

export type AiSettingsView = {
  updatedAt: string | null;
  engine: AiEngine;
  proxy: string;
  cli: CliEngineStatus[];
};

export type AiTaskDraft = {
  title: string;
  description: string;
  priority: 0 | 1 | 2 | 3 | 4;
  labels: string[];
};

export type AiEditAction =
  | "polish"
  | "shorten"
  | "expand"
  | "fix"
  | "translate-en"
  | "translate-zh"
  | "continue"
  | "custom";

// What /api/ai/chat accepts: an inline editor action, or a turn of agent chat.
export type AiChatAction = AiEditAction | "agent";

export type AgentEngineOption = {
  id: AiEngine;
  label: string;
  // Model or account shown next to the name.
  detail: string | null;
  available: boolean;
  // Shown in the empty state when the engine cannot be used yet.
  hint: string | null;
};

/** Composer engine picker row (H-P3-17; #79 adds the API agent). */
export type AgentHarnessOption = {
  id: AgentEngineId;
  label: string;
  detail: string | null;
  available: boolean;
  hint: string | null;
  source?: "harness" | "api";
};

// One entry of the Codex model catalogue on this machine.
export type CodexModel = {
  slug: string;
  label: string;
  description: string;
  defaultEffort: string;
  efforts: { id: string; label: string }[];
  priority: number;
  fast: boolean;
  /** Context window size in tokens when reported by the model catalog. */
  contextWindow?: number;
};

// A skill Codex would load on this machine, exactly as its own skills/list reports it.
// `name` is what turn/start wants back ("plugin:skill" for marketplace skills).
export type AgentSkill = {
  name: string;
  path: string;
  description: string;
  scope: "user" | "repo" | "system" | "admin" | "workspace";
  // True when the skill is a plain folder in ~/.agents/skills, ~/.claude/skills or ~/.codex/skills.
  managed?: boolean;
  /** Short source root label such as "~/.agents/skills" or "~/.claude/skills". */
  sourceRoot?: string;
  /** When its SKILL.md last changed, for "Updated" under Settings › Skills. */
  updatedAt?: string;
};

// Codex's three approval postures, in the order its own menu shows them.
export const AGENT_APPROVALS = [
  { id: "ask", label: "Ask for approval", detail: "Every TaCos write waits for a card." },
  { id: "auto", label: "Approve for me", detail: "Writes go through; risky ones still ask." },
  { id: "full", label: "Full access", detail: "The agent may touch the machine. Delete actions still ask." },
] as const;

export const AI_EDIT_ACTIONS: { id: AiEditAction; label: string }[] = [
  { id: "polish", label: "Improve writing" },
  { id: "shorten", label: "Make shorter" },
  { id: "expand", label: "Expand" },
  { id: "fix", label: "Fix spelling & grammar" },
  { id: "translate-en", label: "Translate to English" },
  { id: "translate-zh", label: "Translate to Chinese" },
];

/** Native harness reasoning-effort labels, kept verbatim across locales so levels like High / XHigh / Max / Ultra / Persistent stay unambiguous. */
export const NATIVE_EFFORT_LABELS: Record<string, string> = {
  "": "Default",
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};

export function nativeEffortLabel(level: { id: string; label?: string } | string): string {
  const id = (typeof level === "string" ? level : level.id).trim().toLowerCase();
  if (id in NATIVE_EFFORT_LABELS) return NATIVE_EFFORT_LABELS[id];
  const fallback = typeof level === "string" ? level : level.label || level.id;
  return fallback;
}
