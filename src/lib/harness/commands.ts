import type { HarnessCommand, HarnessId } from "./types";

/**
 * Curated baseline native slash commands for each built-in harness.
 * Merged with dynamically discovered commands (ACP `available_commands_update`,
 * Claude Code `system.init.slash_commands`, etc.) at runtime.
 */
export const HARNESS_BASELINE_COMMANDS: Record<HarnessId, HarnessCommand[]> = {
  codex: [
    { name: "compact", description: "Compact the current native session history", source: "rpc" },
    { name: "review", description: "Run a code review on current changes", argumentHint: "[target]", source: "rpc" },
    { name: "plan", description: "Switch to planning mode before editing", argumentHint: "[goal]", source: "native" },
    { name: "diff", description: "Inspect current working tree changes", source: "native" },
    { name: "init", description: "Create or update AGENTS.md instructions", source: "native" },
    { name: "clear", description: "Reset the active conversation context", source: "native" },
  ],
  claude: [
    { name: "compact", description: "Summarize conversation to save context", argumentHint: "[focus]", source: "native" },
    { name: "review", description: "Review code changes or pull request", argumentHint: "[ref]", source: "native" },
    { name: "plan", description: "Enter planning mode before edits", source: "native" },
    { name: "init", description: "Initialize project instructions", source: "native" },
    { name: "cost", description: "Show session token usage and cost", source: "native" },
    { name: "clear", description: "Clear conversation history", source: "native" },
  ],
  pi: [
    { name: "compact", description: "Compact session context in Pi", argumentHint: "[instructions]", source: "native" },
    { name: "skill", description: "Invoke a mounted Pi skill", argumentHint: "<name>", source: "native" },
    { name: "tree", description: "Inspect session branches in Pi", source: "native" },
    { name: "reload", description: "Reload tools and extensions", source: "native" },
    { name: "share", description: "Export current Pi session", source: "native" },
  ],
  dsh: [
    { name: "compact", description: "Compact DeepSeek Harness session context", source: "native" },
    { name: "status", description: "Inspect active profile and tools", source: "native" },
    { name: "clear", description: "Start a clean session turn", source: "native" },
    { name: "help", description: "Show available DeepSeek Harness commands", source: "native" },
  ],
  opencode: [
    { name: "compact", description: "Compact OpenCode session history", source: "native" },
    { name: "init", description: "Generate AGENTS.md for this workspace", source: "native" },
    { name: "undo", description: "Revert the previous edit", source: "native" },
    { name: "redo", description: "Re-apply a reverted edit", source: "native" },
    { name: "share", description: "Share session transcript", source: "native" },
  ],
  codebuddy: [
    { name: "compact", description: "Compact WorkBuddy session context", source: "native" },
    { name: "review", description: "Review workspace changes", source: "native" },
    { name: "init", description: "Initialize CODEBUDDY.md", source: "native" },
    { name: "clear", description: "Clear current session state", source: "native" },
  ],
  agy: [
    { name: "compact", description: "Compact Antigravity session context", source: "native" },
    { name: "goal", description: "Run an autonomous persistent goal loop", argumentHint: "<objective>", source: "native" },
    { name: "plan", description: "Plan steps before execution", argumentHint: "[task]", source: "native" },
    { name: "review", description: "Review current work", source: "native" },
  ],
  acp: [
    { name: "compact", description: "Compact ACP agent session context", source: "native" },
    { name: "plan", description: "Ask the ACP agent to plan first", source: "native" },
  ],
};

export function commandsForHarness(
  harness: string,
  discovered?: HarnessCommand[] | null
): HarnessCommand[] {
  const base = (HARNESS_BASELINE_COMMANDS as Record<string, HarnessCommand[] | undefined>)[harness] ?? [];
  if (!discovered || discovered.length === 0) return base;
  const merged = new Map<string, HarnessCommand>();
  for (const cmd of base) merged.set(cmd.name.toLowerCase(), cmd);
  for (const cmd of discovered) {
    const clean = cmd.name.replace(/^\/+/, "").trim();
    if (!clean) continue;
    merged.set(clean.toLowerCase(), { ...cmd, name: clean });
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

export function isKnownHarnessCommand(harness: string | undefined, message: string, discovered?: HarnessCommand[]): boolean {
  const parsed = parseLeadingSlashCommand(message);
  if (!parsed) return false;
  if (!harness) return true;
  return commandsForHarness(harness, discovered).some((cmd) => cmd.name.toLowerCase() === parsed.command);
}
