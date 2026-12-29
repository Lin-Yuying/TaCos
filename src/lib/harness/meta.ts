/**
 * Single source of truth for built-in harness metadata.
 * Pure TypeScript (no node:* imports) so both server and client components can import it.
 */
import type { HarnessId } from "./types";

export type HarnessAuthType = "dual" | "api_only" | "sub_only";
export type HarnessInstallMode = "npm" | "manual";
export type HarnessLoginKind = "browser" | "terminal";

export type HarnessMeta = {
  id: HarnessId;
  label: string;
  authType: HarnessAuthType;
  ownAccount: string | null;
  installMode: HarnessInstallMode;
  npmPackage: string;
  supportsSubscription: boolean;
  loginArgs: string[] | null;
  loginCommand: string | null;
  loginKind: HarnessLoginKind | null;
  authFile: string | null;
  setupCommand?: string;
  setupHint?: string;
};

export const HARNESS_META: Record<HarnessId, HarnessMeta> = {
  codex: {
    id: "codex",
    label: "Codex",
    authType: "dual",
    ownAccount: "ChatGPT",
    installMode: "npm",
    npmPackage: "@openai/codex",
    supportsSubscription: true,
    loginArgs: ["login"],
    loginCommand: "codex login",
    loginKind: "browser",
    authFile: "~/.codex/auth.json",
  },
  claude: {
    id: "claude",
    label: "Claude Code",
    authType: "api_only",
    ownAccount: null,
    installMode: "npm",
    npmPackage: "@anthropic-ai/claude-code",
    supportsSubscription: false,
    loginArgs: null,
    loginCommand: null,
    loginKind: null,
    authFile: null,
  },
  pi: {
    id: "pi",
    label: "Pi",
    authType: "api_only",
    ownAccount: null,
    installMode: "npm",
    npmPackage: "@earendil-works/pi-coding-agent",
    supportsSubscription: false,
    loginArgs: null,
    loginCommand: null,
    loginKind: null,
    authFile: null,
  },
  dsh: {
    id: "dsh",
    label: "DeepSeek Harness",
    authType: "dual",
    ownAccount: "DeepSeek",
    installMode: "npm",
    npmPackage: "@deepseek-ai/dsh",
    supportsSubscription: false,
    loginArgs: null,
    loginCommand: null,
    loginKind: null,
    authFile: "~/.dsh/.credentials.yaml",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    authType: "dual",
    ownAccount: "OpenCode",
    installMode: "npm",
    npmPackage: "opencode-ai",
    supportsSubscription: false,
    loginArgs: ["auth", "login"],
    loginCommand: "opencode auth login",
    loginKind: "terminal",
    authFile: "~/.opencode/auth.json",
  },
  codebuddy: {
    id: "codebuddy",
    label: "WorkBuddy",
    authType: "dual",
    ownAccount: "WorkBuddy",
    installMode: "npm",
    npmPackage: "@tencent-ai/codebuddy-code",
    supportsSubscription: false,
    loginArgs: ["login"],
    loginCommand: "codebuddy login",
    loginKind: "browser",
    authFile: "~/.codebuddy/auth.json",
  },
  agy: {
    id: "agy",
    label: "Antigravity",
    authType: "sub_only",
    ownAccount: "Google",
    installMode: "manual",
    npmPackage: "",
    supportsSubscription: false,
    loginArgs: ["login"],
    loginCommand: "agy login",
    loginKind: "browser",
    authFile: "~/.agy/credentials",
    setupCommand: "agy login",
    setupHint: "Antigravity CLI is not distributed via npm. Install it from the official Antigravity installer, then run agy login.",
  },
  acp: {
    id: "acp",
    label: "ACP agent",
    authType: "sub_only",
    ownAccount: null,
    installMode: "manual",
    npmPackage: "",
    supportsSubscription: false,
    loginArgs: null,
    loginCommand: null,
    loginKind: null,
    authFile: null,
  },
};

export const KNOWN_HARNESS_IDS: readonly HarnessId[] = [
  "codex",
  "claude",
  "pi",
  "dsh",
  "opencode",
  "codebuddy",
  "agy",
  "acp",
];
