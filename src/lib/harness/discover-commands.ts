import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessCommand, HarnessId } from "./types";
import { HARNESS_BASELINE_COMMANDS, commandsForHarness } from "./commands";

const HOME = os.homedir();
const SCAN_TTL_MS = 60_000;

type ScanCache = { at: number; commands: HarnessCommand[] };
const scanCache = new Map<HarnessId, ScanCache>();
const runtimeDiscovered = new Map<HarnessId, HarnessCommand[]>();

/** Record slash commands discovered live from a running harness (Claude/CodeBuddy init, ACP updates). */
export function rememberDiscoveredCommands(harness: HarnessId, commands: HarnessCommand[]): void {
  if (!commands.length) return;
  const existing = runtimeDiscovered.get(harness) ?? [];
  const merged = new Map<string, HarnessCommand>();
  for (const cmd of existing) merged.set(cmd.name.toLowerCase(), cmd);
  for (const cmd of commands) {
    const clean = cmd.name.replace(/^\/+/, "").trim();
    if (!clean) continue;
    merged.set(clean.toLowerCase(), {
      ...cmd,
      name: clean,
      source: cmd.source ?? "discovered",
    });
  }
  runtimeDiscovered.set(harness, [...merged.values()]);
}

export function getRuntimeDiscoveredCommands(harness: HarnessId): HarnessCommand[] {
  return runtimeDiscovered.get(harness) ?? [];
}

function readPromptDescription(filePath: string, fallbackName: string): string {
  try {
    const raw = fs.readFileSync(filePath, "utf8").slice(0, 1500);
    // YAML frontmatter description:
    if (raw.startsWith("---")) {
      const end = raw.indexOf("\n---", 3);
      if (end > 0) {
        const fm = raw.slice(3, end);
        const desc = fm.match(/^\s*description\s*:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim();
        if (desc) return desc.slice(0, 140);
      }
    }
    // First non-empty heading or line
    for (const line of raw.split("\n")) {
      const clean = line.replace(/^#+\s*/, "").trim();
      if (clean && !clean.startsWith("---")) return clean.slice(0, 140);
    }
  } catch {
    /* ignore unreadable file */
  }
  return `Custom prompt /${fallbackName}`;
}

function scanMarkdownCommands(rootDir: string, opts?: { nested?: boolean; prefix?: string }): HarnessCommand[] {
  const results: HarnessCommand[] = [];
  if (!fs.existsSync(rootDir)) return results;
  const walk = (dir: string, segments: string[], depth: number) => {
    if (depth > 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (opts?.nested) walk(full, [...segments, entry.name], depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        const stem = entry.name.slice(0, -3).trim();
        if (!stem || /^readme$/i.test(stem)) continue;
        const rawName = [...segments, stem].join(":");
        const name = opts?.prefix ? `${opts.prefix}${rawName}` : rawName;
        if (!/^[a-zA-Z][\w:-]*$/.test(name)) continue;
        results.push({
          name,
          description: readPromptDescription(full, name),
          source: "custom",
        });
      }
    }
  };
  walk(rootDir, [], 0);
  return results;
}

const CUSTOM_DIRS: Partial<Record<HarnessId, { dir: string; nested?: boolean }[]>> = {
  codex: [{ dir: path.join(HOME, ".codex", "prompts"), nested: false }],
  claude: [{ dir: path.join(HOME, ".claude", "commands"), nested: true }],
  codebuddy: [
    { dir: path.join(HOME, ".codebuddy", "commands"), nested: true },
    { dir: path.join(HOME, ".workbuddy", "commands"), nested: true },
  ],
  pi: [{ dir: path.join(HOME, ".pi", "agent", "prompts"), nested: false }],
  opencode: [
    { dir: path.join(HOME, ".config", "opencode", "command"), nested: true },
    { dir: path.join(HOME, ".opencode", "commands"), nested: true },
  ],
  dsh: [{ dir: path.join(HOME, ".dsh", "commands"), nested: true }],
};

/** Load a custom Codex prompt markdown body by command name (if present in ~/.codex/prompts). */
export function loadCodexCustomPrompt(name: string, args: string): string | null {
  if (!/^[a-zA-Z][\w-]*$/.test(name)) return null;
  const filePath = path.join(HOME, ".codex", "prompts", `${name}.md`);
  if (!fs.existsSync(filePath)) return null;
  try {
    let body = fs.readFileSync(filePath, "utf8");
    if (body.startsWith("---")) {
      const end = body.indexOf("\n---", 3);
      if (end > 0) body = body.slice(end + 4).trim();
    }
    if (body.includes("$ARGUMENTS")) {
      return body.replaceAll("$ARGUMENTS", args);
    }
    return args ? `${body.trim()}\n\n${args}` : body.trim();
  } catch {
    return null;
  }
}

/** Discover baseline + local custom + runtime-discovered commands for one harness. */
export function discoverHarnessCommands(harness: HarnessId): HarnessCommand[] {
  const hit = scanCache.get(harness);
  let custom: HarnessCommand[];
  if (hit && Date.now() - hit.at < SCAN_TTL_MS) {
    custom = hit.commands;
  } else {
    custom = [];
    for (const target of CUSTOM_DIRS[harness] ?? []) {
      custom.push(...scanMarkdownCommands(target.dir, { nested: target.nested }));
    }
    scanCache.set(harness, { at: Date.now(), commands: custom });
  }
  return commandsForHarness(harness, [...custom, ...getRuntimeDiscoveredCommands(harness)]);
}

/** Discover commands for a list of harnesses (used by desktop runner capabilities). */
export function discoverAllHarnessCommands(harnesses: HarnessId[]): Partial<Record<HarnessId, HarnessCommand[]>> {
  const out: Partial<Record<HarnessId, HarnessCommand[]>> = {};
  for (const id of harnesses) {
    out[id] = discoverHarnessCommands(id);
  }
  // Ensure any known harness falls back to baseline cleanly.
  for (const id of Object.keys(HARNESS_BASELINE_COMMANDS) as HarnessId[]) {
    if (!out[id]) out[id] = HARNESS_BASELINE_COMMANDS[id];
  }
  return out;
}
