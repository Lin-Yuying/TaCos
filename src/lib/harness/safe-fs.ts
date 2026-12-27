import fs from "node:fs";
import path from "node:path";
import type { ChildProcess } from "node:child_process";

const STRIPPED_ENV_KEYS = new Set([
  "TACOS_RUNNER_TOKEN",
  "TACOS_RUNNER_URL",
  "TACOS_API_AGENT_KEY",
  "TACOS_API_AGENT_BASE_URL",
  "TACOS_ADMIN_PASSWORD",
  "TACOS_AI_SECRET",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "CODEBUDDY_API_KEY",
  "CODEBUDDY_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
]);

/**
 * Verifies no path component strictly inside `root` (or `target` itself) is a symlink,
 * and that the resolved target stays strictly inside `root`.
 */
export function assertNoSymlinkUnder(root: string, target: string): string {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing path outside allowed root: ${rel}`);
  }
  const parts = rel ? rel.split(path.sep) : [];
  let current = resolvedRoot;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing symlink inside harness cwd: ${rel}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") break;
      throw err;
    }
  }
  return resolvedTarget;
}

/** Ensures every directory component under `root` exists without traversing symlinks. */
export function mkdirNoFollow(root: string, dir: string, mode = 0o700): string {
  const resolvedRoot = path.resolve(root);
  const resolvedDir = path.resolve(dir);
  const rel = path.relative(resolvedRoot, resolvedDir);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing directory outside allowed root: ${rel}`);
  }
  fs.mkdirSync(resolvedRoot, { recursive: true, mode });
  let current = resolvedRoot;
  for (const part of rel ? rel.split(path.sep) : []) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing symlink directory inside harness cwd: ${rel}`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`Expected directory inside harness cwd: ${rel}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        fs.mkdirSync(current, { mode });
      } else {
        throw err;
      }
    }
  }
  return resolvedDir;
}

/**
 * Writes a file without following symlinks on the target or any parent segment under `root`.
 */
export function writeFileNoFollow(
  root: string,
  target: string,
  content: string | Buffer,
  options: { mode?: number } = {}
): void {
  const safeTarget = assertNoSymlinkUnder(root, target);
  mkdirNoFollow(root, path.dirname(safeTarget), 0o700);
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0);
  const fd = fs.openSync(safeTarget, flags, options.mode ?? 0o600);
  try {
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    fs.writeFileSync(fd, buf);
  } finally {
    fs.closeSync(fd);
  }
}

/** Copies process.env with runner credentials, server secrets, and ambient vendor keys removed. */
export function sanitizedHarnessEnv(
  base: NodeJS.ProcessEnv = process.env,
  extra?: Record<string, string>
): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (STRIPPED_ENV_KEYS.has(key)) continue;
    env[key] = value;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      env[key] = value;
    }
  }
  return env as NodeJS.ProcessEnv;
}

/** Best-effort process termination (process group on POSIX when detached, direct kill otherwise). */
export function killProcessTree(child: ChildProcess | null | undefined, signal: NodeJS.Signals = "SIGTERM"): void {
  if (!child || !child.pid) return;
  try {
    if (process.platform !== "win32") {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch {
        /* fallback to direct kill when not a process group leader */
      }
    }
    child.kill(signal);
  } catch {
    /* already exited */
  }
}
