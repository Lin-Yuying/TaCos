import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessId } from "./types";

const HOME = os.homedir();
const CACHE_MS = 30_000;

function customBinsFile(): string {
  const dir = process.env.TACOS_DATA_DIR || path.join(os.homedir(), ".tacos");
  return path.join(dir, "harness-bins.json");
}

export function getCustomHarnessBins(): Partial<Record<HarnessId, string>> {
  const file = customBinsFile();
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) return {};
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Partial<Record<HarnessId, string>> = {};
    for (const key of Object.keys(HARNESS_BIN_ENV) as HarnessId[]) {
      const value = (parsed as Record<string, unknown>)[key];
      if (typeof value === "string" && value.trim() && path.isAbsolute(value.trim()) && !/[\0\r\n]/.test(value)) {
        out[key] = value.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function setCustomHarnessBin(id: HarnessId, customPath: string | null): Partial<Record<HarnessId, string>> {
  const file = customBinsFile();
  const dir = path.dirname(file);
  const existing = getCustomHarnessBins();
  const trimmed = typeof customPath === "string" ? customPath.trim() : "";

  if (!trimmed) {
    delete existing[id];
  } else {
    if (/[\0\r\n]/.test(trimmed)) {
      throw new Error("Binary path contains invalid characters.");
    }
    if (!path.isAbsolute(trimmed)) {
      throw new Error("Binary path must be an absolute path.");
    }
    if (!executable(trimmed)) {
      throw new Error("Binary path does not exist or is not executable.");
    }
    existing[id] = trimmed;
  }

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    throw new Error("Refusing to write harness binary config through a symlink.");
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(existing, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  clearHarnessDetectCache();
  return existing;
}

type Cached<T> = { at: number; value: T };
const binaryCache = new Map<string, Cached<string | null>>();
const versionCache = new Map<string, Cached<string | null>>();
const refreshing=new Map<string,Promise<void>>();let generation=0;
function asyncExec(binary:string,args:string[]):Promise<string|null>{return new Promise(resolve=>execFile(binary,args,{encoding:"utf8",timeout:5000,maxBuffer:1024*1024},(error,stdout)=>resolve(error?null:stdout.trim().split("\n")[0].trim()||null)));}
async function refreshBinary(id:HarnessId){const key=`binary:${id}`;if(refreshing.has(key))return refreshing.get(key);const current=generation;
 const work=(async()=>{let found:string|null=null;const override=process.env[HARNESS_BIN_ENV[id]]?.trim();const custom=getCustomHarnessBins()[id];for(const candidate of [...(override?[override]:[]),...(custom?[custom]:[]),...HARNESS_CANDIDATES[id]])if(executable(candidate)){found=candidate;break;}
 if(!found)for(const name of HARNESS_SHELL_NAMES[id]){const value=await asyncExec(process.platform==="win32"?"cmd.exe":"/bin/sh",process.platform==="win32"?["/c",`where ${name}`]:["-lc",`command -v ${name}`]);if(value&&executable(value)){found=value;break;}}
 if(current===generation)binaryCache.set(id,{at:Date.now(),value:found});})();refreshing.set(key,work);try{await work;}finally{if(refreshing.get(key)===work)refreshing.delete(key);}
}
async function refreshVersion(id:HarnessId,binary:string){const key=`${id}:${binary}`;if(refreshing.has(key))return refreshing.get(key);const current=generation;
 const work=(async()=>{const value=await asyncExec(binary,HARNESS_VERSION_ARGS[id]);if(current===generation)versionCache.set(key,{at:Date.now(),value});})();refreshing.set(key,work);try{await work;}finally{if(refreshing.get(key)===work)refreshing.delete(key);}
}
export async function warmHarnessDetectCache(){await Promise.all((Object.keys(HARNESS_BIN_ENV) as HarnessId[]).map(async id=>{await refreshBinary(id);const binary=binaryCache.get(id)?.value;if(binary)await refreshVersion(id,binary);}));}


export const HARNESS_BIN_ENV: Record<HarnessId, string> = {
  codex: "TACOS_CODEX_BIN",
  pi: "TACOS_PI_BIN",
  dsh: "TACOS_DSH_BIN",
  opencode: "TACOS_OPENCODE_BIN",
  claude: "TACOS_CLAUDE_BIN",
  codebuddy: "TACOS_CODEBUDDY_BIN",
  agy: "TACOS_AGY_BIN",
  acp: "TACOS_ACP_BIN",
};

export const HARNESS_CANDIDATES: Record<HarnessId, string[]> = {
  codex: [
    path.join(HOME, ".local/bin/codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    path.join(HOME, ".npm-global/bin/codex"),
  ],
  pi: [
    path.join(HOME, ".local/bin/pi"),
    "/opt/homebrew/bin/pi",
    "/usr/local/bin/pi",
    path.join(HOME, ".npm-global/bin/pi"),
  ],
  dsh: [
    path.join(HOME, ".local/bin/dsh"),
    "/opt/homebrew/bin/dsh",
    "/usr/local/bin/dsh",
    path.join(HOME, ".npm-global/bin/dsh"),
  ],
  opencode: [
    path.join(HOME, ".opencode/bin/opencode"),
    path.join(HOME, ".local/bin/opencode"),
    "/opt/homebrew/bin/opencode",
    "/usr/local/bin/opencode",
  ],
  claude: [
    path.join(HOME, ".local/bin/claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    path.join(HOME, ".npm-global/bin/claude"),
  ],
  codebuddy: [
    path.join(HOME, ".local/bin/codebuddy"),
    path.join(HOME, ".local/bin/cbc"),
    "/opt/homebrew/bin/codebuddy",
    "/usr/local/bin/codebuddy",
  ],
  // Antigravity's installer puts agy in ~/.local/bin.
  agy: [
    path.join(HOME, ".local/bin/agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ],
  acp: [
    path.join(HOME, ".local/bin/acp"),
    "/opt/homebrew/bin/acp",
    "/usr/local/bin/acp",
  ],
};

/** Primary CLI name for PATH lookup. codebuddy also accepts `cbc`. */
export const HARNESS_SHELL_NAMES: Record<HarnessId, string[]> = {
  codex: ["codex"],
  pi: ["pi"],
  dsh: ["dsh"],
  opencode: ["opencode"],
  claude: ["claude"],
  codebuddy: ["codebuddy", "cbc"],
  agy: ["agy"],
  acp: ["acp"],
};

export const HARNESS_VERSION_ARGS: Record<HarnessId, string[]> = {
  codex: ["--version"],
  pi: ["--version"],
  dsh: ["--version"],
  opencode: ["--version"],
  claude: ["--version"],
  codebuddy: ["--version"],
  agy: ["--version"],
  acp: ["--version"],
};

export function executable(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function fromShell(name: string): string | null {
  const command = process.platform === "win32" ? "where" : "command -v";
  const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
  const args = process.platform === "win32" ? ["/c", `${command} ${name}`] : ["-lc", `${command} ${name}`];
  try {
    const out = execFileSync(shell, args, {
      encoding: "utf8",
      timeout: 4_000,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\n")[0]
      .trim();
    return out && executable(out) ? out : null;
  } catch {
    return null;
  }
}

export function findHarnessBinary(id: HarnessId): string | null {
  const cached = binaryCache.get(id);
  if(cached){if(Date.now()-cached.at>=CACHE_MS)void refreshBinary(id);return cached.value&&executable(cached.value)?cached.value:null;}

  const override = process.env[HARNESS_BIN_ENV[id]]?.trim();
  const custom = getCustomHarnessBins()[id];
  let found: string | null = null;
  if (override && executable(override)) found = override;
  if (!found && custom && executable(custom)) found = custom;

  for (const candidate of HARNESS_CANDIDATES[id]) {
    if (found) break;
    if (executable(candidate)) found = candidate;
  }

  if (!found) {
    for (const name of HARNESS_SHELL_NAMES[id]) {
      found = fromShell(name);
      if (found) break;
    }
  }

  binaryCache.set(id, { at: Date.now(), value: found });
  return found;
}

export function readHarnessVersion(id: HarnessId, binary: string): string | null {
  const key = `${id}:${binary}`;
  const cached = versionCache.get(key);
  if(cached){if(Date.now()-cached.at>=CACHE_MS)void refreshVersion(id,binary);return cached.value;}

  let version: string | null = null;
  try {
    const out = execFileSync(binary, HARNESS_VERSION_ARGS[id], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    })
      .trim()
      .split("\n")[0]
      .trim();
    version = out || null;
  } catch {
    version = null;
  }

  versionCache.set(key, { at: Date.now(), value: version });
  return version;
}

export function clearHarnessDetectCache(): void {
  generation++;refreshing.clear();
  binaryCache.clear();
  versionCache.clear();
}

export function readJsonFile(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
