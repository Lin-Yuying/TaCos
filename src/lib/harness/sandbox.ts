import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * OS-level filesystem sandbox for shared-agent runs (`personal = 0`).
 *
 * A shared agent runs on its host's computer for teammates. Without a dedicated sandbox,
 * the host's CLI harness could read ~/Desktop, ~/Documents, ~/.ssh, or other repos.
 * This module:
 *   1. Allocates an isolated per-run working directory under
 *      `<runnerDir>/shared-agents/<agentId>/runs/<runId>/`.
 *   2. On macOS, generates a Seatbelt (.sb) profile and wraps child-process launch with
 *      `/usr/bin/sandbox-exec -f <profile>` so reading or writing anywhere under $HOME
 *      outside the run workdir + minimal CLI runtime dirs + explicit host-granted
 *      read-only paths is denied by the kernel.
 *   3. Sanitizes host-configured read-only directory allowlists.
 */

export type SharedAgentSandbox = {
  agentId: string;
  runId: string;
  /** Host-explicitly-granted read-only directories (never writable). */
  readonlyPaths: string[];
};

const MAX_READONLY_PATHS = 10;

function safeSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(0, 48);
  return cleaned || fallback;
}

const SENSITIVE_HOME_SEGMENTS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".tacos",
  ".codex",
  ".claude",
  ".pi",
  ".opencode",
  ".codebuddy",
  ".gemini",
  path.join(".config", "gh"),
  path.join("Library", "Keychains"),
  path.join("Library", "Cookies"),
  path.join("Library", "Application Support", "Tacos"),
  path.join("Library", "Application Support", "TaCos"),
];

function isSensitiveHostPath(resolved: string): boolean {
  const home = path.resolve(os.homedir());
  if (resolved === "/" || resolved === home) return true;
  for (const rel of SENSITIVE_HOME_SEGMENTS) {
    const blocked = path.resolve(home, rel);
    if (resolved === blocked || resolved.startsWith(blocked + path.sep)) return true;
  }
  return false;
}

export function normalizeSandboxReadonlyPaths(paths: unknown): string[] {
  if (!Array.isArray(paths)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of paths) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const expanded = trimmed.startsWith("~/") ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
    if (!path.isAbsolute(expanded)) continue;
    const resolved = path.resolve(expanded);
    if (isSensitiveHostPath(resolved)) continue;
    try {
      const real = fs.realpathSync(resolved);
      if (isSensitiveHostPath(real)) continue;
    } catch {
      // Directory may be created later; static check already passed.
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
    if (out.length >= MAX_READONLY_PATHS) break;
  }
  return out;
}

export function parseSandboxReadonlyPaths(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    return normalizeSandboxReadonlyPaths(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function prepareSharedAgentWorkdir(input: { agentId: string; runId: string }): string {
  const root = process.env.TACOS_RUNNER_DIR || path.join(os.homedir(), ".tacos");
  const dir = path.join(
    root,
    "shared-agents",
    safeSegment(input.agentId, "agent"),
    "runs",
    safeSegment(input.runId, "run")
  );
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function escapeSbString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function realAndRaw(p: string): string[] {
  const resolved = path.resolve(p);
  const out = [resolved];
  try {
    const real = fs.realpathSync(resolved);
    if (real !== resolved) out.push(real);
  } catch {
    // Path may not exist yet.
  }
  return out;
}

function subpathRules(paths: string[]): string {
  const unique = [...new Set(paths.flatMap(realAndRaw))];
  return unique.map((p) => `  (subpath "${escapeSbString(p)}")`).join("\n");
}

function literalRules(paths: string[]): string {
  const unique = [...new Set(paths.flatMap(realAndRaw))];
  return unique.map((p) => `  (literal "${escapeSbString(p)}")`).join("\n");
}

function ancestorLiterals(paths: string[], stopAt: string): string[] {
  const root = path.resolve(stopAt);
  const out = new Set<string>([root]);
  for (const raw of paths.flatMap(realAndRaw)) {
    let cur = path.resolve(raw);
    while (cur && cur !== root && cur !== path.dirname(cur)) {
      if (cur.startsWith(root + path.sep)) out.add(cur);
      cur = path.dirname(cur);
    }
  }
  return [...out];
}

/**
 * Prepares an isolated per-run CODEX_HOME inside `<workdir>/.codex-home` containing
 * ONLY runtime auth/config files copied from the host's Codex home — never `sessions/`,
 * `archived_sessions/`, `history.jsonl`, `memories/`, or `sqlite/`. This ensures a
 * shared-agent Codex run can authenticate and write its own ephemeral session without
 * ever seeing or touching the host user's private Codex history.
 */
export function prepareIsolatedCodexHome(workdir: string): string {
  const srcHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const dstHome = path.join(workdir, ".codex-home");
  fs.mkdirSync(dstHome, { recursive: true, mode: 0o700 });
  const safeFiles = [
    "auth.json",
    "config.toml",
    "models_cache.json",
    "version.json",
    "cap_sid",
  ];
  for (const name of safeFiles) {
    const src = path.join(srcHome, name);
    const dst = path.join(dstHome, name);
    try {
      if (fs.existsSync(src) && fs.statSync(src).isFile()) {
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o600);
      }
    } catch {
      // Optional file missing or unreadable; ignore.
    }
  }
  return dstHome;
}

/**
 * Builds a macOS Seatbelt profile that blocks access to the host's personal home directory
 * and external /Volumes by default while permitting the shared agent's dedicated run
 * directory, temp folders, minimal CLI runtime binaries/caches (with host private session
 * histories explicitly denied), and explicit host-granted read-only directories.
 */
export function buildSeatbeltProfile(input: {
  workdir: string;
  readonlyPaths: string[];
  extraReadPaths?: string[];
  extraReadFiles?: string[];
  extraWritePaths?: string[];
}): string {
  const home = os.homedir();
  const tmpdir = os.tmpdir();
  const cliRuntimeDirs = [
    path.join(home, ".codex"),
    path.join(home, ".claude"),
    path.join(home, ".pi"),
    path.join(home, ".opencode"),
    path.join(home, ".codebuddy"),
    path.join(home, ".config"),
    path.join(home, ".cache"),
    path.join(home, ".npm"),
    path.join(home, ".nvm"),
    path.join(home, ".local"),
    path.join(home, ".volta"),
    path.join(home, ".bun"),
    path.join(home, ".asdf"),
    path.join(home, ".cargo"),
    path.join(home, "Library", "Caches"),
  ];
  const cliRuntimeFiles = [
    path.join(home, ".claude.json"),
    path.join(home, ".claude.json.lock"),
    path.join(home, ".npmrc"),
  ];

  // Host private CLI transcripts, memories, credentials, and TaCos runner state that MUST remain unreadable.
  const privateHistoryDirs = [
    path.join(home, ".codex", "sessions"),
    path.join(home, ".codex", "archived_sessions"),
    path.join(home, ".codex", "memories"),
    path.join(home, ".codex", "log"),
    path.join(home, ".codex", "sqlite"),
    path.join(home, ".claude", "projects"),
    path.join(home, ".claude", "todos"),
    path.join(home, ".claude", "plans"),
    path.join(home, ".pi", "agent", "sessions"),
    path.join(home, ".tacos"),
    path.join(home, ".ssh"),
    path.join(home, ".gnupg"),
    path.join(home, ".aws"),
    path.join(home, ".kube"),
    path.join(home, ".config", "gh"),
    path.join(home, "Library", "Keychains"),
    path.join(home, "Library", "Cookies"),
    path.join(home, "Library", "Application Support", "Tacos"),
    path.join(home, "Library", "Application Support", "TaCos"),
  ];
  const privateHistoryFiles = [
    path.join(home, ".codex", "history.jsonl"),
    path.join(home, ".claude", "history.jsonl"),
  ];

  const runtimeRwDirs = [
    tmpdir,
    "/tmp",
    "/private/tmp",
    "/private/var/folders",
    ...cliRuntimeDirs,
    ...(input.extraWritePaths ?? []),
  ];

  const roDirs = [
    ...normalizeSandboxReadonlyPaths(input.readonlyPaths),
    ...(input.extraReadPaths ?? []).filter((p) => Boolean(p && path.isAbsolute(p))),
  ];
  const roFiles = (input.extraReadFiles ?? []).filter((p) => Boolean(p && path.isAbsolute(p)));

  // Permit stat/traversal (metadata only — never readdir or file content read!) along exact
  // ancestor directories from $HOME and /Volumes to allowed workdir/readonly/CLI paths.
  const allAllowedPaths = [input.workdir, ...runtimeRwDirs, ...roDirs, ...roFiles, ...cliRuntimeFiles];
  const traversalDirs = [
    ...new Set([
      ...ancestorLiterals(allAllowedPaths, home),
      ...ancestorLiterals(allAllowedPaths, "/Volumes"),
    ]),
  ];

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    ";; Deny all reads and writes under host user's home directory and external /Volumes by default.",
    "(deny file-read* file-write*",
    subpathRules([home]),
    '  (subpath "/Volumes")',
    ")",
    ";; Deny writing anywhere under /Users by default.",
    "(deny file-write*",
    '  (subpath "/Users")',
    ")",
    ";; Allow stat/traversal only along ancestor folders leading to allowed paths (never listing personal dirs).",
    "(allow file-read-metadata",
    literalRules(traversalDirs),
    ")",
    ";; Re-allow temp and minimal CLI runtime state.",
    "(allow file-read* file-write*",
    subpathRules(runtimeRwDirs),
    ")",
    "(allow file-read* file-write*",
    literalRules(cliRuntimeFiles),
    ")",
  ];

  if (roDirs.length > 0 || roFiles.length > 0) {
    lines.push(
      ";; Host-granted read-only directories and exact runtime shims.",
      "(allow file-read*",
      ...(roDirs.length > 0 ? [subpathRules(roDirs)] : []),
      ...(roFiles.length > 0 ? [literalRules(roFiles)] : []),
      ")",
      ";; Enforce strictly read-only on host-granted directories and runtime shims.",
      "(deny file-write*",
      ...(roDirs.length > 0 ? [subpathRules(roDirs)] : []),
      ...(roFiles.length > 0 ? [literalRules(roFiles)] : []),
      ")"
    );
  }

  // IMPORTANT (Seatbelt last-match-wins): keep sensitive/private deny rules AFTER roDirs
  // so host-configured read-only paths can NEVER override ~/.tacos, CLI history, or credentials.
  // Only the dedicated per-run workdir is re-allowed at the very end.
  lines.push(
    ";; Block reading or writing host private CLI sessions, transcripts, memories, credentials, and ~/.tacos.",
    "(deny file-read* file-write*",
    subpathRules(privateHistoryDirs),
    literalRules(privateHistoryFiles),
    ")",
    ";; Re-allow read/write strictly inside this shared agent's dedicated run directory.",
    "(allow file-read* file-write*",
    subpathRules([input.workdir]),
    ")"
  );

  return `${lines.join("\n")}\n`;
}

const MAC_SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export function isOsSandboxSupported(): boolean {
  return process.platform === "darwin" && fs.existsSync(MAC_SANDBOX_EXEC);
}

/**
 * Wraps a child-process launch with OS-level filesystem isolation when `sandbox` is provided.
 * Writes the Seatbelt profile into `<cwd>/.tacos-sandbox.sb` (0600) on macOS.
 */
export function wrapSandboxedSpawn(
  command: string,
  args: string[],
  sandbox: SharedAgentSandbox | null | undefined,
  opts: { cwd: string; extraReadPaths?: string[]; extraReadFiles?: string[]; extraWritePaths?: string[] }
): { command: string; args: string[]; sandboxed: boolean; profilePath?: string } {
  if (!sandbox) return { command, args, sandboxed: false };
  if (!isOsSandboxSupported()) {
    return { command, args, sandboxed: false };
  }
  const extraReadPaths = [...(opts.extraReadPaths ?? [])];
  const extraReadFiles = [...(opts.extraReadFiles ?? [])];
  // Ensure the spawned executable and node/shim directories remain readable even if installed under $HOME.
  for (const bin of [command, process.execPath]) {
    if (bin && path.isAbsolute(bin)) {
      extraReadPaths.push(path.dirname(bin));
    }
  }
  const profile = buildSeatbeltProfile({
    workdir: opts.cwd,
    readonlyPaths: sandbox.readonlyPaths,
    extraReadPaths,
    extraReadFiles,
    extraWritePaths: opts.extraWritePaths,
  });
  const profilePath = path.join(opts.cwd, ".tacos-sandbox.sb");
  fs.mkdirSync(opts.cwd, { recursive: true, mode: 0o700 });
  fs.writeFileSync(profilePath, profile, { mode: 0o600 });
  return {
    command: MAC_SANDBOX_EXEC,
    args: ["-f", profilePath, command, ...args],
    sandboxed: true,
    profilePath,
  };
}
