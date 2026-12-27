/**
 * Import from Claude Code and Codex: reads their own config files on this computer and offers the
 * APIs found there. The files are only read, never changed. Keys stay on this computer: the page
 * sees a candidate's last 4 characters and its ref, and importing reads the file again by ref.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ALL_PRESETS } from "./model-presets";

export type ImportSource = "claude" | "codex";

/** What the page sees of an API found in another tool's config. */
export type ImportCandidate = {
  ref: string;
  source: ImportSource;
  label: string;
  baseUrl: string;
  anthropicUrl: string;
  keyHint: string;
  model: string;
  /** No key was found next to the address (Codex reads it from an environment variable). */
  missingKey: boolean;
};

type Found = ImportCandidate & { key: string };

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function hint(key: string): string {
  return key ? `••••${key.slice(-4)}` : "";
}

function hostLabel(url: string, fallback: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return fallback;
  }
}

/**
 * The OpenAI-format address that goes with an Anthropic-format one: a known service's own, else
 * the same host with a trailing /anthropic dropped (Kimi, Zhipu and most proxies put it there).
 */
function openAiAddressFor(anthropicUrl: string): string {
  const known = ALL_PRESETS.find((preset) => preset.anthropicUrl && preset.anthropicUrl.replace(/\/+$/, "") === anthropicUrl);
  if (known) return known.baseUrl;
  return `${anthropicUrl.replace(/\/anthropic$/, "")}/v1`;
}

/** ~/.claude/settings.json: env.ANTHROPIC_BASE_URL with ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY. */
function fromClaude(home: string): Found[] {
  const text = readText(path.join(home, ".claude", "settings.json"));
  if (!text) return [];
  let env: Record<string, unknown> = {};
  try {
    env = ((JSON.parse(text) as { env?: Record<string, unknown> }).env ?? {}) as Record<string, unknown>;
  } catch {
    return [];
  }
  const str = (name: string) => (typeof env[name] === "string" ? (env[name] as string).trim() : "");
  const url = str("ANTHROPIC_BASE_URL").replace(/\/+$/, "");
  const key = str("ANTHROPIC_AUTH_TOKEN") || str("ANTHROPIC_API_KEY");
  if (!url && !key) return [];
  const anthropicUrl = url || "https://api.anthropic.com";
  return [{
    ref: "claude:settings",
    source: "claude",
    label: hostLabel(anthropicUrl, "Claude Code"),
    baseUrl: openAiAddressFor(anthropicUrl),
    anthropicUrl,
    key,
    keyHint: hint(key),
    model: str("ANTHROPIC_MODEL"),
    missingKey: !key,
  }];
}

/** The string value of `name = "..."` in one TOML table body; enough for Codex's flat tables. */
function tomlString(body: string, name: string): string {
  const match = new RegExp(`^\\s*${name}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)')`, "m").exec(body);
  if (!match) return "";
  return match[1] !== undefined ? match[1].replace(/\\(["\\])/g, "$1") : match[2];
}

/** [table] headers and the text under each, top-level keys under "". */
function tomlTables(text: string): Map<string, string> {
  const tables = new Map<string, string>();
  let current = "";
  let lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*(#.*)?$/.exec(line);
    if (header) {
      tables.set(current, lines.join("\n"));
      current = header[1].trim().replace(/"/g, "");
      lines = [];
    } else {
      lines.push(line);
    }
  }
  tables.set(current, lines.join("\n"));
  return tables;
}

const ALLOWED_ENV_KEYS =
  /^(OPENAI|ANTHROPIC|DEEPSEEK|GEMINI|GOOGLE|OPENROUTER|TOGETHER|GROQ|MISTRAL|XAI|MOONSHOT|DASHSCOPE|ZHIPU|SILICONFLOW|VOLC|ARK|TACOS_MODEL)_[A-Z0-9_]*$/;

/** ~/.codex/config.toml [model_providers.*] and an OPENAI_API_KEY in ~/.codex/auth.json. */
function fromCodex(home: string): Found[] {
  const found: Found[] = [];
  const text = readText(path.join(home, ".codex", "config.toml"));
  if (text) {
    const tables = tomlTables(text);
    const top = tables.get("") ?? "";
    const model = tomlString(top, "model");
    const chosen = tomlString(top, "model_provider");
    for (const [name, body] of tables) {
      if (!name.startsWith("model_providers.")) continue;
      const id = name.slice("model_providers.".length);
      const baseUrl = tomlString(body, "base_url").replace(/\/+$/, "");
      if (!baseUrl) continue;
      const envKey = tomlString(body, "env_key");
      // The desktop app does not read your shell, so a key kept in an environment variable is
      // found only when this process happens to have it and it is an allowlisted provider var.
      const envVal = envKey && ALLOWED_ENV_KEYS.test(envKey) ? (process.env[envKey] ?? "").trim() : "";
      const key = tomlString(body, "experimental_bearer_token") || envVal;
      found.push({
        ref: `codex:provider:${id}`,
        source: "codex",
        label: tomlString(body, "name") || hostLabel(baseUrl, id),
        baseUrl,
        anthropicUrl: "",
        key,
        keyHint: hint(key),
        model: id === chosen ? model : "",
        missingKey: !key,
      });
    }
  }
  const auth = readText(path.join(home, ".codex", "auth.json"));
  if (auth) {
    try {
      const key = (JSON.parse(auth) as { OPENAI_API_KEY?: unknown }).OPENAI_API_KEY;
      if (typeof key === "string" && key.trim()) {
        found.push({
          ref: "codex:auth",
          source: "codex",
          label: "OpenAI",
          baseUrl: "https://api.openai.com/v1",
          anthropicUrl: "",
          key: key.trim(),
          keyHint: hint(key.trim()),
          model: "",
          missingKey: false,
        });
      }
    } catch {
      // Not JSON: nothing to offer.
    }
  }
  return found;
}

function findAll(home: string): Found[] {
  return [...fromClaude(home), ...fromCodex(home)];
}

/** What can be imported, without keys. */
export function findImportCandidates(home: string = os.homedir()): ImportCandidate[] {
  return findAll(home).map((found) => {
    const candidate: ImportCandidate & { key?: string } = { ...found };
    delete candidate.key;
    return candidate;
  });
}

/** One candidate with its key, read again from the file at import time. */
export function readImportCandidate(ref: string, home: string = os.homedir()): (ImportCandidate & { key: string }) | null {
  return findAll(home).find((candidate) => candidate.ref === ref) ?? null;
}
