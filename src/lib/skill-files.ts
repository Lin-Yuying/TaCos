import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentSkill } from "@/lib/ai-constants";
import type { RunSkill, SkillFile } from "@/lib/org/skills";

/**
 * Local machine skill discovery, reading, creation and safe external installation.
 * Directly scans ~/.agents/skills, ~/.claude/skills and ~/.codex/skills without requiring
 * any single CLI (such as codex app-server) to be installed or running.
 */
const MAX_LOCAL_FILES = 30;
const MAX_LOCAL_FILE_BYTES = 150_000;
const MAX_LOCAL_SKILL_BYTES = 1_000_000;
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|tgz|dmg|exe|bin|woff2?|ttf|otf|mp3|mp4|mov|wav|sqlite|db|pyc|so|dylib|node)$/i;

function skillsHome(): string {
  const override = process.env.TACOS_SKILLS_HOME?.trim();
  return override ? path.resolve(override) : os.homedir();
}

export function localSkillRoots(): { dir: string; label: string }[] {
  const home = skillsHome();
  return [
    { dir: path.join(home, ".agents", "skills"), label: "~/.agents/skills" },
    { dir: path.join(home, ".claude", "skills"), label: "~/.claude/skills" },
    { dir: path.join(home, ".codex", "skills"), label: "~/.codex/skills" },
  ];
}

export function primaryLocalSkillRoot(): string {
  return path.join(skillsHome(), ".agents", "skills");
}

export function shortenHomePath(file: string): string {
  const home = skillsHome();
  const dir = file.replace(/[/\\]SKILL\.md$/i, "");
  if (dir === home || dir.startsWith(home + path.sep)) {
    return `~${dir.slice(home.length).replaceAll("\\", "/")}`;
  }
  return dir
    .replace(/^(\/Users|\/home)\/[^/]+/, "~")
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~")
    .replaceAll("\\", "/");
}

type SkillFolder = { root: string; dir: string; name: string };

function resolveSkillFolder(file: string): SkillFolder | null {
  if (typeof file !== "string" || !file.trim()) return null;
  const resolved = path.resolve(file);
  if (path.basename(resolved) !== "SKILL.md") return null;
  const dir = path.dirname(resolved);
  const name = path.basename(dir);
  const root = path.dirname(dir);
  const roots = localSkillRoots().map((r) => r.dir);
  if (!roots.includes(root)) return null;
  if (!name || name.startsWith(".")) return null;
  return { root, dir, name };
}

/** True when a path is a plain skill folder inside ~/.agents/skills, ~/.claude/skills or ~/.codex/skills. */
export function isManagedSkillPath(file: string): boolean {
  return resolveSkillFolder(file) !== null;
}

/** Derive a safe ASCII folder slug even for pure Chinese or mixed display names. */
export function safeLocalSkillSlug(name: string, explicitSlug?: string): string {
  const candidate = (explicitSlug || "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");
  if (SAFE_SLUG.test(candidate)) return candidate;
  const trimmed = name.trim();
  const ascii = trimmed
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 54)
    .replace(/-+$/, "");
  const hasNonAscii = /[^\x00-\x7f]/.test(trimmed);
  if (!hasNonAscii && SAFE_SLUG.test(ascii)) return ascii;
  const hash = crypto.createHash("sha256").update(trimmed || "skill").digest("hex").slice(0, 6);
  const combined = ascii ? `${ascii}-${hash}` : `skill-${hash}`;
  return combined.slice(0, 64).replace(/-+$/, "");
}

/** Parse YAML frontmatter name & description (including quoted and folded multiline values). */
export function parseSkillMarkdownMeta(raw: string, fallbackName: string): { name: string; description: string; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  const fmMatch = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  let fmName = "";
  let fmDesc = "";
  let body = normalized;
  if (fmMatch) {
    const fm = fmMatch[1] ?? "";
    body = (fmMatch[2] ?? "").replace(/^\n+/, "");
    const lines = fm.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const keyMatch = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
      if (!keyMatch) continue;
      const key = keyMatch[1]!.toLowerCase();
      let val = (keyMatch[2] ?? "").trim();
      if (val === ">" || val === "|" || val === ">-" || val === "|-") {
        const collected: string[] = [];
        while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1] ?? "")) {
          collected.push((lines[++i] ?? "").trim());
        }
        val = collected.join(" ").trim();
      } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).trim();
      }
      if (key === "name" && !fmName) fmName = val;
      if (key === "description" && !fmDesc) fmDesc = val;
    }
  }
  if (!fmDesc) {
    const paragraphs = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    const nonHeading = paragraphs
      .filter((p) => !/^#+\s+[^\n]*$/.test(p))
      .map((p) => p.replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim())
      .find((p) => p.length > 0);
    const fallbackPara = paragraphs
      .map((p) => p.replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim())
      .find((p) => p.length > 0);
    fmDesc = (nonHeading ?? fallbackPara ?? "").slice(0, 260);
  }
  return {
    name: (fmName || fallbackName).trim(),
    description: fmDesc.replace(/\s+/g, " ").trim().slice(0, 300),
    body,
  };
}

function buildSkillMarkdown(slug: string, description: string, body: string): string {
  const normalized = body.replace(/\r\n/g, "\n");
  const rest = normalized.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/^\n+/, "");
  const oneLine = description.replace(/\s+/g, " ").trim();
  const safeDesc = /^[A-Za-z0-9][A-Za-z0-9 .,/()_-]*$/.test(oneLine) && !/^(true|false|yes|no|on|off|null|~)$/i.test(oneLine)
    ? oneLine
    : JSON.stringify(oneLine);
  return `---\nname: ${slug}\ndescription: ${safeDesc}\n---\n\n${rest.trimEnd()}\n`;
}

/**
 * Directly scan ~/.agents/skills, ~/.claude/skills and ~/.codex/skills on this machine.
 * Fast, synchronous, zero dependency on Codex CLI, and preserves symlinked skill folders.
 */
export function scanLocalSkills(): AgentSkill[] {
  const found: AgentSkill[] = [];
  const seen = new Set<string>();
  for (const { dir: root, label } of localSkillRoots()) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const folderPath = path.join(root, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(folderPath);
      } catch {
        continue;
      }
      if (!stat.isDirectory()) continue;
      const skillFile = path.join(folderPath, "SKILL.md");
      let fileStat: fs.Stats;
      try {
        fileStat = fs.statSync(skillFile);
        if (!fileStat.isFile()) continue;
      } catch {
        continue;
      }
      let raw = "";
      try {
        raw = fs.readFileSync(skillFile, "utf8");
      } catch {
        continue;
      }
      const meta = parseSkillMarkdownMeta(raw, entry.name);
      const token = entry.name;
      const dedupeKey = token.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      found.push({
        name: token,
        path: skillFile,
        description: meta.description || meta.name || token,
        scope: "user",
        managed: true,
        sourceRoot: label,
        updatedAt: fileStat.mtime.toISOString(),
      });
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

export type SkippedSkillFile = { path: string; reason: string };

const SENSITIVE_NAME_RE =
  /(^|[._-])(secret|secrets|token|tokens|credential|credentials|apikey|api_key|passwd|password)([._-]|$)/i;
const SENSITIVE_EXT_RE = /\.(key|pem|p12|pfx|jks|env)$/i;
const LOCAL_OVERRIDE_RE = /(^|[/.])[^/]+\.local(\.[^/]+)?$/i;
const SSH_KEY_RE = /^(id_rsa|id_ed25519|id_ecdsa)(\..*)?$/i;

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(pattern: string): RegExp {
  const escaped = escapeRegex(pattern).replace(/\\\*/g, "[^/]*").replace(/\\\?/g, "[^/]");
  return new RegExp(`^${escaped}$`, "i");
}

/** Parse basic .gitignore rules inside a skill folder so ignored local files are never shared. */
function loadGitignoreMatcher(rootDir: string): (relPath: string, isDir: boolean) => boolean {
  const file = path.join(rootDir, ".gitignore");
  let raw = "";
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return () => false;
  }
  const rules: { dirOnly: boolean; anchored: boolean; match: (rel: string, base: string) => boolean }[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const dirOnly = line.endsWith("/");
    const clean = line.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!clean) continue;
    const anchored = line.startsWith("/") || clean.includes("/");
    const re = globToRegex(clean);
    rules.push({
      dirOnly,
      anchored,
      match: (rel, base) => (anchored ? re.test(rel) : re.test(base) || re.test(rel)),
    });
  }
  return (relPath, isDir) => {
    const norm = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
    const base = path.posix.basename(norm);
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.match(norm, base)) return true;
    }
    return false;
  };
}

function sensitiveSkipReason(relPath: string, stat: fs.Stats): string | null {
  const norm = relPath.replaceAll("\\", "/");
  const base = path.posix.basename(norm);
  const isMarkdown = /\.md$/i.test(base);
  if (LOCAL_OVERRIDE_RE.test(norm)) return "local config (*.local.*)";
  if (SENSITIVE_EXT_RE.test(base) || /^\.env(\.|$)/i.test(base) || SSH_KEY_RE.test(base)) {
    return "sensitive key or env file";
  }
  if (!isMarkdown && SENSITIVE_NAME_RE.test(base)) {
    return "sensitive credential filename";
  }
  if (process.platform !== "win32" && !isMarkdown && (stat.mode & 0o077) === 0) {
    return "private file permissions (0600)";
  }
  return null;
}

function collectSkillFiles(
  dir: string,
  relBase = "",
  acc: {
    files: SkillFile[];
    skipped: SkippedSkillFile[];
    totalBytes: number;
    isIgnored: (rel: string, isDir: boolean) => boolean;
  } = { files: [], skipped: [], totalBytes: 0, isIgnored: () => false }
): { files: SkillFile[]; skipped: SkippedSkillFile[] } {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { files: acc.files, skipped: acc.skipped };
  }
  for (const entry of entries) {
    if (acc.files.length >= MAX_LOCAL_FILES) break;
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "__pycache__") continue;
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      if (acc.isIgnored(rel, true)) {
        acc.skipped.push({ path: `${rel}/`, reason: ".gitignore" });
        continue;
      }
      if (rel.split("/").length <= 3) collectSkillFiles(full, rel, acc);
      continue;
    }
    if (!stat.isFile() || BINARY_EXT.test(entry.name)) continue;
    if (acc.isIgnored(rel, false)) {
      acc.skipped.push({ path: rel, reason: ".gitignore" });
      continue;
    }
    const secretReason = sensitiveSkipReason(rel, stat);
    if (secretReason) {
      acc.skipped.push({ path: rel, reason: secretReason });
      continue;
    }
    if (stat.size > MAX_LOCAL_FILE_BYTES) continue;
    if (acc.totalBytes + stat.size > MAX_LOCAL_SKILL_BYTES) continue;
    try {
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) continue; // skip binary files
      acc.totalBytes += buf.byteLength;
      acc.files.push({ path: rel, body: buf.toString("utf8") });
    } catch {
      continue;
    }
  }
  return { files: acc.files, skipped: acc.skipped };
}

/** Read a managed local skill folder by folder name/slug or SKILL.md path (honoring .gitignore & sensitive-file guards). */
export function readLocalSkillFolder(
  nameOrPath: string
): { slug: string; name: string; description: string; path: string; files: SkillFile[]; skipped: SkippedSkillFile[] } | null {
  const target = nameOrPath.trim();
  if (!target) return null;
  let skillFile: string | null = null;
  let folderName = "";
  if (isManagedSkillPath(target) && fs.existsSync(target)) {
    skillFile = path.resolve(target);
    folderName = path.basename(path.dirname(skillFile));
  } else {
    const local = scanLocalSkills();
    const lower = target.toLowerCase();
    const hit = local.find((s) => s.name.toLowerCase() === lower || s.name.toLowerCase().split(":").pop() === lower);
    if (hit && fs.existsSync(hit.path)) {
      skillFile = hit.path;
      folderName = path.basename(path.dirname(hit.path));
    }
  }
  if (!skillFile) return null;
  const dir = path.dirname(skillFile);
  let rawSkillMd = "";
  try {
    rawSkillMd = fs.readFileSync(skillFile, "utf8");
  } catch {
    return null;
  }
  const meta = parseSkillMarkdownMeta(rawSkillMd, folderName);
  const isIgnored = loadGitignoreMatcher(dir);
  const { files, skipped } = collectSkillFiles(dir, "", { files: [], skipped: [], totalBytes: 0, isIgnored });
  // Ensure SKILL.md is first
  files.sort((a, b) => (a.path === "SKILL.md" ? -1 : b.path === "SKILL.md" ? 1 : a.path.localeCompare(b.path)));
  if (!files.some((f) => f.path === "SKILL.md")) {
    files.unshift({ path: "SKILL.md", body: rawSkillMd });
  }
  const slug = safeLocalSkillSlug(folderName);
  return {
    slug,
    name: meta.name || folderName,
    description: meta.description || meta.name || folderName,
    path: skillFile,
    files,
    skipped,
  };
}

/** Convert a local skill folder into a RunSkill ready for writeRunSkills / skillsInline. */
export function localSkillToRunSkill(nameOrPath: string): RunSkill | null {
  const read = readLocalSkillFolder(nameOrPath);
  if (!read) return null;
  return {
    slug: read.slug,
    name: read.name,
    description: read.description,
    files: read.files,
  };
}

function assertSafeRelativeFile(rel: string): string {
  const cleaned = rel.trim().replaceAll("\\", "/").split("/").filter(Boolean);
  if (!cleaned.length || rel.trim().startsWith("/") || cleaned.some((p) => p === "." || p === ".." || p.startsWith("."))) {
    throw new Error(`Invalid skill file path: ${rel}`);
  }
  return cleaned.join("/");
}

/** Write a skill folder safely into ~/.agents/skills/<slug>/. */
export function writeLocalSkillFolder(input: {
  name: string;
  slug?: string;
  description: string;
  body?: string;
  files?: SkillFile[];
}): { slug: string; name: string; description: string; dir: string; path: string; files: SkillFile[] } {
  const name = input.name.trim();
  if (!name) throw new Error("Skill name is required");
  const slug = safeLocalSkillSlug(name, input.slug);
  const description = (input.description || name).trim().slice(0, 300);
  const root = primaryLocalSkillRoot();
  fs.mkdirSync(root, { recursive: true });
  const dir = path.resolve(root, slug);
  if (!dir.startsWith(root + path.sep)) throw new Error("Invalid skill directory");

  const files: SkillFile[] = [];
  if (input.files && input.files.length > 0) {
    let hasMain = false;
    for (const f of input.files.slice(0, MAX_LOCAL_FILES)) {
      const rel = assertSafeRelativeFile(f.path);
      if (rel === "SKILL.md") {
        hasMain = true;
        files.push({ path: "SKILL.md", body: buildSkillMarkdown(slug, description, f.body) });
      } else {
        files.push({ path: rel, body: f.body });
      }
    }
    if (!hasMain) {
      files.unshift({ path: "SKILL.md", body: buildSkillMarkdown(slug, description, input.body ?? `# ${name}\n`) });
    }
  } else {
    files.push({ path: "SKILL.md", body: buildSkillMarkdown(slug, description, input.body ?? `# ${name}\n`) });
  }

  fs.mkdirSync(dir, { recursive: true });
  for (const file of files) {
    const target = path.resolve(dir, file.path);
    if (!target.startsWith(dir + path.sep)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.body, "utf8");
  }
  const skillPath = path.join(dir, "SKILL.md");
  return { slug, name, description, dir, path: skillPath, files };
}

function candidateSkillUrls(source: string): { urls: string[]; hintName: string } {
  const trimmed = source.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") throw new Error("Only https:// skill sources are supported");
    if (parsed.hostname === "github.com") {
      const parts = parsed.pathname.split("/").filter(Boolean);
      // https://github.com/owner/repo/blob/branch/path/to/SKILL.md
      if (parts.length >= 5 && (parts[2] === "blob" || parts[2] === "tree")) {
        const [owner, repo, mode, branch, ...rest] = parts;
        const tail = rest.join("/");
        const base = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${tail}`;
        const urls = mode === "blob" && /SKILL\.md$/i.test(tail) ? [base] : [`${base.replace(/\/+$/, "")}/SKILL.md`];
        const hintName = (rest.at(-1)?.replace(/\.md$/i, "") === "SKILL" ? rest.at(-2) : rest.at(-1)) || repo || "skill";
        return { urls, hintName };
      }
      if (parts.length >= 2) {
        const [owner, repo, ...rest] = parts;
        const sub = rest.join("/").replace(/\/+$/, "");
        const urls = sub
          ? [
              `https://raw.githubusercontent.com/${owner}/${repo}/main/${sub}/SKILL.md`,
              `https://raw.githubusercontent.com/${owner}/${repo}/master/${sub}/SKILL.md`,
            ]
          : [
              `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
              `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
            ];
        return { urls, hintName: rest.at(-1) || repo || "skill" };
      }
    }
    const hintName = parsed.pathname.split("/").filter(Boolean).filter((s) => !/^SKILL\.md$/i.test(s)).at(-1) || "skill";
    return { urls: [trimmed], hintName };
  }
  // GitHub shorthand: owner/repo, owner/repo@skillName, or owner/repo/path/to/skill
  const atMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@([A-Za-z0-9_.-]+)$/.exec(trimmed);
  if (atMatch) {
    const [, owner, repo, skill] = atMatch;
    return {
      hintName: skill!,
      urls: [
        `https://raw.githubusercontent.com/${owner}/${repo}/main/skills/${skill}/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/main/.agents/skills/${skill}/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/main/.claude/skills/${skill}/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/main/${skill}/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/master/skills/${skill}/SKILL.md`,
      ],
    };
  }
  const ghMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(.+))?$/.exec(trimmed);
  if (ghMatch) {
    const [, owner, repo, subRaw] = ghMatch;
    const sub = (subRaw || "").replace(/^\/+|\/+$/g, "");
    const urls = sub
      ? /SKILL\.md$/i.test(sub)
        ? [`https://raw.githubusercontent.com/${owner}/${repo}/main/${sub}`, `https://raw.githubusercontent.com/${owner}/${repo}/master/${sub}`]
        : [
            `https://raw.githubusercontent.com/${owner}/${repo}/main/${sub}/SKILL.md`,
            `https://raw.githubusercontent.com/${owner}/${repo}/main/skills/${sub}/SKILL.md`,
            `https://raw.githubusercontent.com/${owner}/${repo}/master/${sub}/SKILL.md`,
          ]
      : [
          `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
          `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
        ];
    const hintName = sub ? sub.split("/").filter((s) => !/^SKILL\.md$/i.test(s)).at(-1) || repo! : repo!;
    return { urls, hintName };
  }
  throw new Error("Provide an https:// SKILL.md URL or GitHub owner/repo[@skill] reference");
}

/** Safely download a remote SKILL.md (no arbitrary script execution) and install into ~/.agents/skills/<slug>/. */
export async function installExternalSkillToLocal(input: {
  source: string;
  name?: string;
  description?: string;
}): Promise<{ slug: string; name: string; description: string; dir: string; path: string; sourceUrl: string; files: SkillFile[] }> {
  const { urls, hintName } = candidateSkillUrls(input.source);
  let rawText: string | null = null;
  let sourceUrl = "";
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "TaCos-Skill-Installer/1.0", Accept: "text/plain, text/markdown, */*" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) continue;
      const text = await res.text();
      if (!text.trim() || Buffer.byteLength(text) > MAX_LOCAL_FILE_BYTES) continue;
      if (/^\s*<!doctype\s+html/i.test(text) || /^\s*<html\b/i.test(text)) continue;
      rawText = text;
      sourceUrl = url;
      break;
    } catch {
      continue;
    }
  }
  if (!rawText) {
    throw new Error(`Could not fetch a valid SKILL.md from ${input.source}`);
  }
  const meta = parseSkillMarkdownMeta(rawText, input.name?.trim() || hintName);
  const finalName = input.name?.trim() || meta.name || hintName;
  const finalDesc = input.description?.trim() || meta.description || finalName;
  const written = writeLocalSkillFolder({
    name: finalName,
    slug: safeLocalSkillSlug(hintName || finalName),
    description: finalDesc,
    body: meta.body || rawText,
  });
  return { ...written, sourceUrl };
}
