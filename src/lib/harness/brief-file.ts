import fs from "node:fs";
import path from "node:path";
import { assertNoSymlinkUnder, mkdirNoFollow, writeFileNoFollow } from "./safe-fs";
import type { HarnessId } from "./types";

// Agent org decision 8: a turn's brief goes into the instruction file the harness reads on
// its own, between two HTML comments, instead of a system-prompt flag. A later turn replaces
// only that block; anything else in the file stays. File names follow what each harness
// reads (checked against Multica's runtimeConfigPath, 2026-12-03): CodeBuddy reads
// CODEBUDDY.md, the others AGENTS.md. agy reads rule files instead: see writeAgyBrief.

export const BRIEF_BEGIN = "<!-- BEGIN TACOS BRIEF (written by TaCos for each turn; do not edit) -->";
export const BRIEF_END = "<!-- END TACOS BRIEF -->";

const FILES: Partial<Record<HarnessId, string>> = {
  codex: "AGENTS.md",
  pi: "AGENTS.md",
  dsh: "AGENTS.md",
  opencode: "AGENTS.md",
  codebuddy: "CODEBUDDY.md",
};

export function briefFileName(harness: HarnessId): string | null {
  return FILES[harness] ?? null;
}

/** Splices `brief` into `existing`: replaces an old block, or appends one after a blank line. */
export function spliceBrief(existing: string, brief: string): string {
  const text = brief.replaceAll(BRIEF_BEGIN, "").replaceAll(BRIEF_END, "").trim();
  const block = text ? `${BRIEF_BEGIN}\n${text}\n${BRIEF_END}\n` : "";
  const start = existing.indexOf(BRIEF_BEGIN);
  const endAt = start >= 0 ? existing.indexOf(BRIEF_END, start) : -1;
  if (start >= 0 && endAt >= 0) {
    let end = endAt + BRIEF_END.length;
    if (existing[end] === "\n") end += 1;
    return existing.slice(0, start) + block + existing.slice(end);
  }
  if (!block) return existing;
  if (!existing.trim()) return block;
  return `${existing.replace(/\n*$/, "")}\n\n${block}`;
}

/** Writes this turn's brief into the harness's instruction file under `cwd`. Returns the file. */
export function writeBriefFile(cwd: string, harness: HarnessId, brief: string): string | null {
  const name = briefFileName(harness);
  if (!name) return null;
  const file = assertNoSymlinkUnder(cwd, path.join(cwd, name));
  mkdirNoFollow(cwd, cwd, 0o700);
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const next = spliceBrief(existing, brief);
  if (next !== existing) writeFileNoFollow(cwd, file, next, { mode: 0o600 });
  return file;
}

// Claude Code runs with --bare, which reads no CLAUDE.md, so the brief goes into a file TaCos
// owns and reaches it through --append-system-prompt-file. The same file every turn keeps the
// front of the prompt unchanged, which is what its prompt cache matches on.
export function writeClaudeBrief(cwd: string, brief: string): string {
  const dir = mkdirNoFollow(cwd, path.join(cwd, ".tacos-claude"), 0o700);
  const file = assertNoSymlinkUnder(cwd, path.join(dir, "brief.md"));
  const text = `${brief.trim()}\n`;
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if (existing !== text) writeFileNoFollow(cwd, file, text, { mode: 0o600 });
  return file;
}

// agy reads every .md under .agents/rules/ in its workspace, but only the first 24,000 bytes of
// each file (decision 8, from Multica's runtimeBriefInRuleFiles). The brief is split at blank
// lines into files under that size. The turn's folder belongs to TaCos, so whole files are written.
const AGY_RULES = path.join(".agents", "rules");
const AGY_PART_BYTES = 20_000;
const AGY_PART = /^tacos-brief-\d+\.md$/;

export function splitBrief(brief: string, limit = AGY_PART_BYTES): string[] {
  const parts: string[] = [];
  let current = "";
  const add = (piece: string) => {
    const next = current ? `${current}\n\n${piece}` : piece;
    if (Buffer.byteLength(next) <= limit) { current = next; return; }
    if (current) parts.push(current);
    current = piece;
    // One paragraph over the limit is cut by characters.
    while (Buffer.byteLength(current) > limit) {
      let cut = Math.min(current.length, limit);
      while (Buffer.byteLength(current.slice(0, cut)) > limit) cut -= 1;
      parts.push(current.slice(0, cut));
      current = current.slice(cut);
    }
  };
  for (const piece of brief.trim().split(/\n{2,}/)) if (piece.trim()) add(piece);
  if (current) parts.push(current);
  return parts;
}

/** Writes this turn's brief as agy rule files under `cwd`, removing parts a longer brief left. */
export function writeAgyBrief(cwd: string, brief: string): string[] {
  const dir = mkdirNoFollow(cwd, path.join(cwd, AGY_RULES), 0o700);
  const parts = splitBrief(brief);
  const files = parts.map((part, index) => {
    const file = assertNoSymlinkUnder(cwd, path.join(dir, `tacos-brief-${index + 1}.md`));
    writeFileNoFollow(cwd, file, `${part}\n`, { mode: 0o600 });
    return file;
  });
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (AGY_PART.test(name) && !files.includes(full)) {
      if (!fs.lstatSync(full).isSymbolicLink()) fs.rmSync(full);
    }
  }
  return files;
}
