import { execFile } from "node:child_process";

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
      probe = new Promise<string[]>((resolve) => {
        execFile(binary, ["-c", "plugins={}", "mcp", "list", "--json"], {
          cwd, env, timeout: 1_500, maxBuffer: 1024 * 1024, windowsHide: true,
        }, (error, stdout) => {
          const result = error ? hit?.names ?? [] : enabledAmbientCodexMcpNames(stdout);
          if (cached.size >= 64) cached.delete(cached.keys().next().value!);
          cached.set(key, { names: result, expires: Date.now() + (error ? FAILED_WINDOW_MS : WINDOW_MS) });
          resolve(result);
        });
      }).finally(() => inFlight.delete(key));
      inFlight.set(key, probe);
    }
    names = await probe;
  }
  // The CLI validates each override before merging; a disabled entry still needs a
  // transport. Using the current executable is portable and it will never be started.
  return names.flatMap((name) => [
    "-c", `mcp_servers.${name}={enabled=false,command=${JSON.stringify(process.execPath)}}`,
  ]);
}
