import os from "node:os";
import path from "node:path";

// Codex reads skills from these two folders on a member's computer. TaCos only lists them, as
// "On this machine · read only" under Team › Skills (design-final p23/04); workspace skills
// are made and changed there and reach runs through the run folder.

const HOME = os.homedir();
const CODEX_ROOT = path.join(HOME, ".codex", "skills");
const AGENTS_ROOT = path.join(HOME, ".agents", "skills");
const ROOTS = [CODEX_ROOT, AGENTS_ROOT];

// Both Codex and the `skills` CLI install one folder per skill, so a manageable skill is
// exactly `<root>/<name>/SKILL.md` two levels deep.
type SkillFolder = { root: string; dir: string; name: string };

function resolveSkillFolder(file: string): SkillFolder | null {
  if (typeof file !== "string" || !file.trim()) return null;
  const resolved = path.resolve(file);
  if (path.basename(resolved) !== "SKILL.md") return null;
  const dir = path.dirname(resolved);
  const name = path.basename(dir);
  const root = path.dirname(dir);
  if (!ROOTS.includes(root)) return null;
  if (!name || name.startsWith(".")) return null;
  return { root, dir, name };
}

// A plain skill folder a member made, as opposed to plugin, system or repo skills.
export function isManagedSkillPath(file: string): boolean {
  return resolveSkillFolder(file) !== null;
}
