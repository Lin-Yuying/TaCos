import type { HarnessCommand, HarnessId } from "./types";

/**
 * Local TaCos chat commands executed immediately in the UI without sending junk text
 * to the model. Available across every engine including the built-in API agent.
 */
export const TACOS_CHAT_COMMANDS: HarnessCommand[] = [
  { name: "new", description: "Start a new conversation", source: "tacos" },
  { name: "temporary", description: "Toggle temporary chat (no memory)", source: "tacos" },
  { name: "fork", description: "Branch a new conversation from the latest reply", source: "tacos" },
  { name: "context", description: "Toggle the right-hand context panel", source: "tacos" },
  { name: "clear", description: "Reset and start a clean conversation", source: "tacos" },
  { name: "settings", description: "Open My agent settings", source: "tacos" },
];

export const API_AGENT_COMMANDS: HarnessCommand[] = [
  { name: "compact", description: "Summarize earlier turns to free context", source: "rpc" },
  { name: "plan", description: "Draft a step-by-step plan before taking actions", argumentHint: "[goal]", source: "prompt" },
  { name: "review", description: "Review the bound project, tasks, and documents", argumentHint: "[focus]", source: "prompt" },
];

/**
 * Curated, genuinely executable commands for every built-in harness.
 * Merged with local custom prompts/commands (~/.codex/prompts, ~/.claude/commands, etc.)
 * and runtime-discovered commands (Claude/CodeBuddy system.init.slash_commands,
 * ACP/Antigravity available_commands_update).
 */
export const HARNESS_BASELINE_COMMANDS: Record<HarnessId, HarnessCommand[]> = {
  codex: [
    { name: "compact", description: "Compact the current native Codex session history", source: "rpc" },
    { name: "review", description: "Run native Codex code review (uncommitted, branch, commit, or instructions)", argumentHint: "[target | base <branch> | commit <sha>]", source: "rpc" },
    { name: "goal", description: "View, set, or clear this thread's Codex goal", argumentHint: "[objective | clear]", source: "rpc" },
    { name: "mcp", description: "Inspect connected MCP servers and status", source: "rpc" },
    { name: "status", description: "Show Codex model, session, and plan rate limits", source: "rpc" },
    { name: "undo", description: "Revert the last turn in Codex session history", source: "rpc" },
    { name: "plan", description: "Draft a step-by-step plan before making any edits", argumentHint: "[goal]", source: "prompt" },
    { name: "diff", description: "Inspect and summarize current working tree changes", source: "prompt" },
    { name: "init", description: "Create or update AGENTS.md instructions", source: "prompt" },
  ],
  claude: [
    { name: "compact", description: "Summarize conversation to save context", argumentHint: "[focus]", source: "native" },
    { name: "plan", description: "Run this turn in Claude Code native Plan Mode", argumentHint: "[goal]", source: "native" },
    { name: "review", description: "Review code changes or pull request", argumentHint: "[ref]", source: "native" },
    { name: "security-review", description: "Audit recent changes for security vulnerabilities", source: "native" },
    { name: "init", description: "Initialize or update CLAUDE.md instructions", source: "native" },
    { name: "cost", description: "Show Claude session token usage and cost", source: "native" },
    { name: "status", description: "Show Claude Code session and account status", source: "native" },
    { name: "memory", description: "Inspect Claude memory files for this project", source: "native" },
    { name: "doctor", description: "Check Claude Code environment health", source: "native" },
    { name: "pr-comments", description: "Fetch and review pull request comments", source: "native" },
  ],
  codebuddy: [
    { name: "compact", description: "Compact WorkBuddy session context", argumentHint: "[focus]", source: "native" },
    { name: "plan", description: "Run this turn in WorkBuddy native Plan Mode", argumentHint: "[goal]", source: "native" },
    { name: "review", description: "Review workspace changes", argumentHint: "[target]", source: "native" },
    { name: "init", description: "Initialize CODEBUDDY.md instructions", source: "native" },
    { name: "status", description: "Show WorkBuddy session and account status", source: "native" },
    { name: "cost", description: "Show session token usage", source: "native" },
    { name: "memory", description: "Inspect WorkBuddy memory rules", source: "native" },
  ],
  pi: [
    { name: "compact", description: "Compact session context in Pi", argumentHint: "[instructions]", source: "native" },
    { name: "skill", description: "Invoke a mounted Pi skill", argumentHint: "<name>", source: "native" },
    { name: "plan", description: "Draft a step-by-step plan before making any edits", argumentHint: "[goal]", source: "prompt" },
    { name: "review", description: "Review current workspace changes", argumentHint: "[target]", source: "prompt" },
    { name: "tree", description: "Inspect session branches in Pi", source: "native" },
    { name: "reload", description: "Reload tools and extensions", source: "native" },
    { name: "share", description: "Export current Pi session", source: "native" },
    { name: "status", description: "Summarize current session and workspace status", source: "prompt" },
  ],
  dsh: [
    { name: "compact", description: "Compact DeepSeek Harness session context", source: "native" },
    { name: "plan", description: "Draft a step-by-step plan before making any edits", argumentHint: "[goal]", source: "prompt" },
    { name: "review", description: "Review current workspace changes", argumentHint: "[target]", source: "prompt" },
    { name: "diff", description: "Inspect and summarize current working tree changes", source: "prompt" },
    { name: "status", description: "Inspect active profile and tools", source: "native" },
    { name: "help", description: "Show available DeepSeek Harness commands", source: "native" },
  ],
  opencode: [
    { name: "compact", description: "Compact OpenCode session history", source: "native" },
    { name: "plan", description: "Draft a step-by-step plan before making any edits", argumentHint: "[goal]", source: "prompt" },
    { name: "review", description: "Review current workspace changes", argumentHint: "[target]", source: "prompt" },
    { name: "init", description: "Generate AGENTS.md for this workspace", source: "native" },
    { name: "undo", description: "Revert the previous edit", source: "native" },
    { name: "redo", description: "Re-apply a reverted edit", source: "native" },
    { name: "share", description: "Share session transcript", source: "native" },
    { name: "diff", description: "Inspect and summarize current working tree changes", source: "prompt" },
  ],
  agy: [
    { name: "goal", description: "Run an autonomous persistent goal loop", argumentHint: "<objective>", source: "native" },
    { name: "plan", description: "Plan steps carefully before execution", argumentHint: "[task]", source: "native" },
    { name: "compact", description: "Compact Antigravity session context", source: "native" },
    { name: "grill-me", description: "Stress-test a plan with interactive questions", argumentHint: "[topic]", source: "native" },
    { name: "teamwork", description: "Coordinate multiple autonomous agents", argumentHint: "[task]", source: "native" },
    { name: "learn", description: "Persist a workflow lesson or preference", argumentHint: "[rule]", source: "native" },
    { name: "boost", description: "Run deep multi-perspective planning and verification", argumentHint: "[task]", source: "native" },
    { name: "review", description: "Review current work", argumentHint: "[target]", source: "native" },
    { name: "browser", description: "Browse or interact with a web page", argumentHint: "[url]", source: "native" },
    { name: "schedule", description: "Schedule a one-shot timer or recurring task", argumentHint: "[spec]", source: "native" },
  ],
  acp: [
    { name: "compact", description: "Compact ACP agent session context", source: "native" },
    { name: "plan", description: "Ask the ACP agent to plan first", argumentHint: "[goal]", source: "native" },
    { name: "review", description: "Review current workspace changes", argumentHint: "[target]", source: "prompt" },
  ],
};

export function commandsForHarness(
  harness: string,
  discovered?: HarnessCommand[] | null,
  opts?: { includeLocal?: boolean }
): HarnessCommand[] {
  const base =
    harness === "api"
      ? API_AGENT_COMMANDS
      : (HARNESS_BASELINE_COMMANDS as Record<string, HarnessCommand[] | undefined>)[harness] ?? [];
  const merged = new Map<string, HarnessCommand>();
  for (const cmd of base) merged.set(cmd.name.toLowerCase(), cmd);
  for (const cmd of discovered ?? []) {
    const clean = cmd.name.replace(/^\/+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    const existing = merged.get(key);
    if (existing) {
      // Keep richer description/argumentHint from baseline if dynamic entry lacks one.
      merged.set(key, {
        ...existing,
        description: cmd.description && cmd.description !== `/${clean}` ? cmd.description : existing.description,
        argumentHint: cmd.argumentHint || existing.argumentHint,
      });
    } else {
      merged.set(key, { ...cmd, name: clean });
    }
  }
  if (opts?.includeLocal) {
    for (const cmd of TACOS_CHAT_COMMANDS) {
      const key = cmd.name.toLowerCase();
      if (!merged.has(key)) merged.set(key, cmd);
    }
  }
  return [...merged.values()];
}

export type ParsedSlashCommand = {
  command: string;
  args: string;
  raw: string;
};

/**
 * Parses a leading native slash command (e.g. "/compact keep errors", "/goal finish audit").
 * Returns null if the message does not start with a slash command token.
 */
export function parseLeadingSlashCommand(message: string): ParsedSlashCommand | null {
  const trimmed = message.trim();
  const match = /^\/([a-zA-Z][\w:-]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  return {
    command: match[1].toLowerCase(),
    args: (match[2] ?? "").trim(),
    raw: trimmed,
  };
}

/**
 * Extracts the latest user message from either a bare resume body or a flattened turn body
 * containing `"New message from the user:\n..."`, then parses any leading slash command.
 */
export function extractTurnSlashCommand(turnBody: string): ParsedSlashCommand | null {
  const direct = parseLeadingSlashCommand(turnBody);
  if (direct) return direct;
  const marker = "New message from the user:\n";
  const idx = turnBody.lastIndexOf(marker);
  if (idx < 0) return null;
  return parseLeadingSlashCommand(turnBody.slice(idx + marker.length));
}

/**
 * Replaces the trailing user message portion of a flattened turn body (or bare resume body)
 * while keeping any preceding workspace snapshot and history intact.
 */
export function replaceTurnUserMessage(turnBody: string, replacement: string): string {
  const marker = "New message from the user:\n";
  const idx = turnBody.lastIndexOf(marker);
  if (idx < 0) return replacement;
  return `${turnBody.slice(0, idx + marker.length)}${replacement}`;
}

/**
 * Expands prompt-mode slash commands (/plan, /diff, /init, /review, /status) into clear,
 * actionable instructions for harnesses that do not intercept them natively.
 * Returns null when the command is not a prompt-mode expansion.
 */
export function expandPromptSlashCommand(
  parsed: ParsedSlashCommand,
  allowedCommands: readonly string[] = ["plan", "diff", "init", "review", "status"]
): string | null {
  if (!allowedCommands.includes(parsed.command)) return null;
  switch (parsed.command) {
    case "plan":
      return parsed.args
        ? `[Plan Mode — Read-only analysis first]\nInspect the relevant context and produce a clear, concrete step-by-step plan for the following goal. Do NOT modify files, tasks, or documents until I approve the plan.\n\nGoal: ${parsed.args}`
        : `[Plan Mode — Read-only analysis first]\nInspect the current conversation and workspace context and propose a clear, concrete step-by-step plan. Do NOT make any edits or write operations until I approve.`;
    case "diff":
      return parsed.args
        ? `Inspect the current working tree changes (e.g. git status and git diff) focusing on: ${parsed.args}. Summarize what changed, any risks, and what remains uncommitted.`
        : `Inspect the current working tree changes (git status and git diff) and provide a concise summary grouped by file and impact.`;
    case "init":
      return parsed.args
        ? `Inspect this project workspace and draft or update AGENTS.md with clear architecture, conventions, commands, and guardrails. Additional focus: ${parsed.args}`
        : `Inspect this project workspace and draft or update AGENTS.md with clear repository layout, build/test commands, coding conventions, and guardrails.`;
    case "review":
      return parsed.args
        ? `Perform a thorough review focusing on: ${parsed.args}. Highlight concrete bugs, edge cases, missing tests, or gaps in priority order.`
        : `Perform a thorough review of the recent work, changes, or bound project state. Highlight concrete issues, risks, and suggested improvements in priority order.`;
    case "status":
      return `Summarize the current session status: bound project, active tasks/progress, open blockers, and any pending work in this workspace.`;
    default:
      return null;
  }
}

export function isLocalTacosCommand(commandName: string): boolean {
  const key = commandName.replace(/^\/+/, "").trim().toLowerCase();
  return TACOS_CHAT_COMMANDS.some((cmd) => cmd.name === key);
}

export function isKnownHarnessCommand(harness: string | undefined, message: string, discovered?: HarnessCommand[]): boolean {
  const parsed = parseLeadingSlashCommand(message);
  if (!parsed) return false;
  if (!harness) return true;
  return commandsForHarness(harness, discovered, { includeLocal: true }).some(
    (cmd) => cmd.name.toLowerCase() === parsed.command
  );
}
