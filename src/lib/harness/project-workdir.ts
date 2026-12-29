import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectMountConfig } from "@/lib/runner/protocol";

function safeSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(0, 48);
  return cleaned || fallback;
}

/**
 * Resolves the effective working directory for a harness turn:
 * 1. If the project has a mounted local directory (`RunnerConfig.projectMounts[projectId]`):
 *    - When `useGitWorktree` is enabled and `localPath` is a Git repo, creates/reuses an
 *      isolated per-thread git worktree under `~/.tacos/worktrees/<proj>/<thread>/` so
 *      3–4 concurrent sessions on the same repo never clobber each other's working tree.
 *    - Otherwise uses `localPath` directly (zero file copy in local/desktop mode).
 * 2. Otherwise falls back to the private per-thread sandbox directory.
 */
export function resolveProjectWorkdir(input: {
  fallbackDir: string;
  projectId: string;
  threadId: string;
  mount?: ProjectMountConfig | null;
}): { cwd: string; isWorktree: boolean; mounted: boolean } {
  const mount = input.mount;
  if (!mount?.localPath?.trim()) {
    return { cwd: input.fallbackDir, isWorktree: false, mounted: false };
  }
  const localPath = path.resolve(mount.localPath.trim());
  if (!fs.existsSync(localPath) || !fs.statSync(localPath).isDirectory()) {
    return { cwd: input.fallbackDir, isWorktree: false, mounted: false };
  }

  if (mount.useGitWorktree && fs.existsSync(path.join(localPath, ".git"))) {
    const worktreesRoot = path.join(
      process.env.TACOS_RUNNER_DIR || path.join(os.homedir(), ".tacos"),
      "worktrees",
      safeSegment(input.projectId, "project")
    );
    const shortThread = safeSegment(input.threadId, "thread").slice(0, 16);
    const worktreePath = path.join(worktreesRoot, shortThread);
    if (fs.existsSync(path.join(worktreePath, ".git"))) {
      return { cwd: worktreePath, isWorktree: true, mounted: true };
    }
    try {
      fs.mkdirSync(worktreesRoot, { recursive: true, mode: 0o700 });
      const branch = `tacos/${shortThread}`;
      execFileSync("git", ["-C", localPath, "worktree", "add", "-B", branch, worktreePath], {
        stdio: "ignore",
        timeout: 15_000,
      });
      return { cwd: worktreePath, isWorktree: true, mounted: true };
    } catch {
      // Fall back to direct mount path if git worktree cannot be initialized (e.g. unborn HEAD).
      return { cwd: localPath, isWorktree: false, mounted: true };
    }
  }

  return { cwd: localPath, isWorktree: false, mounted: true };
}
