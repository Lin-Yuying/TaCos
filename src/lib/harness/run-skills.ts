import fs from "node:fs";
import path from "node:path";
import type { RunSkill } from "@/lib/org/skills";

/**
 * Plan item 22: a run starts with the skills mounted on its agent and turned on. They are
 * written under `<run folder>/.agents/skills/<slug>/`, where Codex (0.166, `skills/list` with
 * the run folder as cwd) and OpenCode (1.19, `opencode debug skill`) find them on their own;
 * Pi gets `--skill <folder>`; the brief lists every skill and its SKILL.md path for the rest.
 * A manifest names the folders TaCos wrote, so a skill turned off since the last run is
 * removed and folders someone else put there are left alone.
 */
export const RUN_SKILLS_DIR = path.join(".agents", "skills");
const MANIFEST = ".tacos-skills.json";

export type WrittenSkill = { name: string; description: string; dir: string; path: string };

function readManifest(root: string): string[] {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8")) as unknown;
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function writeRunSkills(cwd: string, skills: RunSkill[]): WrittenSkill[] {
  const root = path.join(cwd, RUN_SKILLS_DIR);
  const keep = new Set(skills.map((skill) => skill.slug));
  for (const old of readManifest(root)) {
    if (!SAFE_SLUG.test(old) || keep.has(old)) continue;
    fs.rmSync(path.join(root, old), { recursive: true, force: true });
  }
  const written: WrittenSkill[] = [];
  for (const skill of skills) {
    if (!SAFE_SLUG.test(skill.slug)) continue;
    const dir = path.join(root, skill.slug);
    // The folder is rewritten as a whole: a file removed from the skill is gone from the run.
    fs.rmSync(dir, { recursive: true, force: true });
    for (const file of skill.files) {
      const target = path.resolve(dir, file.path);
      if (!target.startsWith(dir + path.sep)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.body);
    }
    written.push({ name: skill.slug, description: skill.description, dir, path: path.join(dir, "SKILL.md") });
  }
  if (written.length || fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, MANIFEST), `${JSON.stringify(written.map((skill) => skill.name))}\n`);
  }
  return written;
}

/** The brief's skills section: names, what each is for, and where its SKILL.md is. */
export function skillsBrief(skills: { slug: string; description: string }[]): string {
  if (!skills.length) return "";
  return [
    "Skills mounted on you. Before using one, read its SKILL.md and follow it:",
    ...skills.map((skill) => `- ${skill.slug}: ${skill.description} (${path.posix.join(".agents/skills", skill.slug, "SKILL.md")})`),
  ].join("\n");
}

/** For the built-in API loop, which has no files to read: the SKILL.md texts themselves. */
export function skillsInline(skills: RunSkill[], limit = 20_000): string {
  if (!skills.length) return "";
  const parts = ["Skills mounted on you. Follow the one that fits the task:"];
  let used = 0;
  for (const skill of skills) {
    const body = skill.files.find((file) => file.path === "SKILL.md")?.body ?? "";
    if (used + body.length > limit) {
      parts.push(`- ${skill.slug}: ${skill.description} (left out: the skills are over ${limit} characters)`);
      continue;
    }
    used += body.length;
    parts.push(`\n### Skill ${skill.slug}\n${body.trim()}`);
  }
  return parts.join("\n");
}
