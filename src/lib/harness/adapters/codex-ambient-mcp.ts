import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WINDOW_MS = 60_000;
const FAILED_WINDOW_MS = 10_000;
const cached = new Map<string, { expires: number; names: string[] }>();
const inFlight = new Map<string, Promise<string[]>>();

export function enabledAmbientCodexMcpNames(json: string): string[] {
  try {
    const entries: unknown = JSON.parse(json);
    if (!Array.isArray(entries)) return [];
    return [...new Set(entries.flatMap((row) =>
      row && row.enabled === true && typeof row.name === "string" && row.name !== "tacos"
        && /^[A-Za-z0-9_-]+$/.test(row.name) ? [row.name as string] : [],
    ))];
  } catch {
    return [];
  }
}

export async function isolateCodexMcpArgs(binary: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const key = JSON.stringify([binary, cwd, env.CODEX_HOME ?? env.HOME ?? ""]);
  const hit = cached.get(key);
  let names: string[];
  if (hit && hit.expires > Date.now()) names = hit.names;
  else {
    let probe = inFlight.get(key);
    if (!probe) {
      // `mcp list` reads effective configuration; it doesn't open the configured servers.
      // The short deadline preserves legacy behavior on older binaries or failed reads.
      probe = new Promise<string[]>((resolve, reject) => {
        execFile(binary, ["-c", "plugins={}", "mcp", "list", "--json"], {
          cwd, env, timeout: 1_500, maxBuffer: 1024 * 1024, windowsHide: true,
        }, (error, stdout) => {
          if (error) {
            if (hit?.names) {
              cached.set(key, { names: hit.names, expires: Date.now() + FAILED_WINDOW_MS });
              resolve(hit.names);
              return;
            }
            reject(new Error(`Could not inspect ambient Codex MCP servers: ${error.message}`));
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(stdout);
          } catch {
            reject(new Error("Could not parse ambient Codex MCP server list."));
            return;
          }
          if (!Array.isArray(parsed)) {
            reject(new Error("Unexpected ambient Codex MCP server list format."));
            return;
          }
          const result = enabledAmbientCodexMcpNames(stdout);
          if (cached.size >= 64) cached.delete(cached.keys().next().value!);
          cached.set(key, { names: result, expires: Date.now() + WINDOW_MS });
          resolve(result);
        });
      }).finally(() => inFlight.delete(key));
      inFlight.set(key, probe);
    }
    names = await probe;
  }
  // The CLI validates each override before merging; a disabled entry still needs a
  // transport. Using the current executable is portable and it will never be started.
  return [
    ...names.flatMap((name) => [
      "-c", `mcp_servers.${name}={enabled=false,command=${JSON.stringify(process.execPath)}}`,
    ]),
    ...isolateCodexPluginArgs(env),
  ];
}

/**
 * Disables third-party Codex plugins enabled in ~/.codex/config.toml (e.g. claude-cowork /
 * deep-research) so a teammate's personal plugins never hijack TaCos agent turns.
 * OpenAI's own bundled/runtime plugins stay untouched.
 */
export function isolateCodexPluginArgs(env: NodeJS.ProcessEnv): string[] {
  const codexHome = env.CODEX_HOME?.trim() || path.join(env.HOME?.trim() || os.homedir(), ".codex");
  const configPath = path.join(codexHome, "config.toml");
  let raw = "";
  try {
    if (!fs.existsSync(configPath)) return [];
    raw = fs.readFileSync(configPath, "utf8");
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const args: string[] = [];
  for (const match of raw.matchAll(/^\[plugins\.(?:"([^"]+)"|([A-Za-z0-9_.-]+))\]\s*$/gm)) {
    const key = (match[1] ?? match[2] ?? "").trim();
    if (!key || seen.has(key)) continue;
    // Keep OpenAI's bundled/primary-runtime plugins; isolate third-party plugins.
    if (/@openai-(?:bundled|primary-runtime)$/.test(key)) continue;
    seen.add(key);
    const tomlKey = /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
    args.push("-c", `plugins.${tomlKey}.enabled=false`);
  }
  return args;
}
