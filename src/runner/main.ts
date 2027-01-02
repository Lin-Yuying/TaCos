/**
 * Runs Agent work on a member's own computer: asks the server for work, runs it through the same
 * harness adapters the desktop app uses, and sends the events back. All traffic is outbound, and
 * the model keys in this process never go to the server.
 */
import { acknowledgeEventBatch,archiveEventBatch,checkEventSpoolCapacity,recoverEventBatches,saveEventBatch } from "./event-spool";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentSkill } from "@/lib/ai-constants";
import { codexDefaults, invalidateLocalSkillsCache, listLocalSkills, openCliStream, skillMentionTokens, skillsInText } from "@/lib/cli-agents";
import { clearHarnessDetectCache, getCustomHarnessBins, warmHarnessDetectCache } from "@/lib/harness/detect-bin";
import { readyWithKeys, signedInHarnesses } from "@/lib/harness/gate";
import { listComposerModels, resolveTurnModel, type ModelAccess } from "@/lib/harness/models";
import { codexSubscription } from "@/lib/harness/adapters/codex-subscription";
import { discoverAllHarnessCommands } from "@/lib/harness/discover-commands";
import { FIRST_CLASS_HARNESS_IDS, getHarnessAdapter, listHarnessDetect, runHarnessInstall, runHarnessUpgrade } from "@/lib/harness/registry";
import { acpAdapter } from "@/lib/harness/adapters/acp";
import { resolveProjectWorkdir } from "@/lib/harness/project-workdir";
import { prepareSharedAgentWorkdir } from "@/lib/harness/sandbox";
import { attachTurnFiles, fileName, type TurnFile } from "@/lib/harness/turn-files";
import { mentionedSkillsPrompt, skillsBrief, writeRunSkills } from "@/lib/harness/run-skills";
import { turnTimer, writeTurnTiming, type TurnTimer } from "@/lib/harness/turn-timing";
import type { TurnEvent } from "@/lib/harness/types";
import { BACKGROUND_LIMITS, guardTurn, NO_TOTAL_LIMIT_MS } from "@/lib/harness/watchdog";
import { isAnthropicHost, keysForHarness, proxiedEndpointFetch } from "@/lib/model-endpoint";
import type { RunSkill } from "@/lib/org/skills";
import type { ClaimedRun, EditPayload, HarnessRecipePayload, HarnessUpdatesPayload, RunnerCapabilities, SkillOpPayload, TurnPayload } from "@/lib/runner/protocol";
import { installExternalSkillToLocal, localSkillToRunSkill, readLocalSkillFolder, shortenHomePath, writeLocalSkillFolder } from "@/lib/skill-files";
import { readConfig } from "./keys";

const SERVER = (process.env.TACOS_RUNNER_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.TACOS_RUNNER_TOKEN ?? "";
const CAPABILITIES_MS = 30_000;
const RETRY_MS = 3_000;
const CONTROL_MS = 2_000;
const FLUSH_MS = 40;
const SEND_ATTEMPTS = 20;
const API_TIMEOUT_MS = 180_000;

const log = (message: string) => console.log(`[runner] ${message}`);

function serverFetch(pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${SERVER}${pathname}`, {
    ...init,
    redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, ...init.headers },
  });
}

function postJson(pathname: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return serverFetch(pathname, { method: "POST", body: JSON.stringify(body), signal });
}

function accessFor(harnessApis: ReturnType<typeof keysForHarness>): ModelAccess {
  return { endpoints: harnessApis?.endpoints ?? [], signedIn: signedInHarnesses() };
}

let cached: { at: number; value: RunnerCapabilities } | null = null;

async function capabilities(): Promise<RunnerCapabilities> {
  if (cached && Date.now() - cached.at < CAPABILITIES_MS) return cached.value;
  await warmHarnessDetectCache();
  const config = readConfig();
  const keyed = FIRST_CLASS_HARNESS_IDS.filter((id) => keysForHarness(config.endpoints, id));
  // #79: ACP is opt-in and stays out of the five Settings rows, but a server still needs
  // to know this computer can run it.
  const harnesses = [...listHarnessDetect(), ...(((process.env.TACOS_ACP_BIN ?? "").trim() || getCustomHarnessBins().acp) ? [acpAdapter.detect()] : [])];
  const ready = harnesses.map((detect) => readyWithKeys(detect, keyed)).filter((d) => d.ready).map((d) => d.id);
  const value: RunnerCapabilities = {
    harnesses,
    keyed,
    signedIn: signedInHarnesses(),
    models: await listComposerModels(ready, accessFor(keysForHarness(config.endpoints, "pi"))),
    skills: (await listLocalSkills()).map((skill) => ({
      ...skill,
      path: shortenHomePath(skill.path),
    })),
    commands: discoverAllHarnessCommands(ready),
    maxConcurrentRuns: configuredMaxRuns(),
    editModel: config.editProvider ? config.editModel : null,
    platform: os.platform(),
    codexDefaults: codexDefaults(),
    subscriptions: { codex: await codexSubscription().catch(() => ({
      source: "none" as const,
      plan: null,
      windows: [],
      hint: "Run codex, then /status.",
      checkedAt: new Date().toISOString(),
    })) },
  };
  cached = { at: Date.now(), value };
  return value;
}

/** Sends events in order, a batch at a time, so a turn's text arrives in step with the model. */
function eventSender(runId: string, abort: AbortController, clock: TurnTimer) {
  let pending:TurnEvent[]=[],bytes=0,sequence=0;
  let flushedFirstVisible=false;
  let terminalFailure:Error|null=null;
  let sending:Promise<void>|null=null,timer:NodeJS.Timeout|null=null;
  const send=async(events:TurnEvent[])=>{
    const startedAt=Date.now(),batch=++sequence,body=JSON.stringify({server:SERVER,runId,sequence:batch,events});
    const spool=await saveEventBatch(runId,batch,body);
    const deadline=Date.now()+(abort.signal.aborted?5000:30000);
    for(let attempt=0;attempt<SEND_ATTEMPTS&&Date.now()<deadline;attempt++){
      if(attempt)clock.uploadRetry();
      try{
        const response=await serverFetch("/api/runner/events",{method:"POST",body,signal:AbortSignal.timeout(Math.max(1,Math.min(8000,deadline-Date.now())))});
        if(response.ok){const ack=await response.json() as {sequence?:number;cancelled?:boolean};
          if(ack.sequence!==undefined&&ack.sequence!==batch)throw new Error("Event acknowledgement mismatch");
          clock.upload(Date.now()-startedAt,Buffer.byteLength(body));
          if(ack.cancelled){await archiveEventBatch(spool);abort.abort();throw new Error(`Run cancelled. Events saved: ${spool}.gz`);}
          await acknowledgeEventBatch(spool);return;
        }
        if(response.status===401||response.status===403)break;
      }catch{/* keep the durable batch for recovery */}
      if(abort.signal.aborted)break;
      await new Promise(resolve=>setTimeout(resolve,Math.min(1000,Math.max(0,deadline-Date.now()))));
    }
    abort.abort();throw new Error(`The server did not acknowledge events. Saved: ${spool}`);
  };
  const flush=():Promise<void>=>{
    if(timer)clearTimeout(timer);timer=null;
    if(terminalFailure)return Promise.reject(terminalFailure);
    if(sending)return sending;
    if(!pending.length)return Promise.resolve();
    sending=(async()=>{while(pending.length){const batch=pending;pending=[];bytes=0;try{await send(batch);}catch(error){terminalFailure=error instanceof Error?error:new Error(String(error));if(pending.length){await saveEventBatch(runId,++sequence,JSON.stringify({server:SERVER,runId,sequence,events:pending}));pending=[];bytes=0;}throw terminalFailure;}}})().finally(()=>{sending=null;});
    return sending;
  };
  return {async push(event:TurnEvent){if(terminalFailure)throw terminalFailure;pending.push(event);bytes+=Buffer.byteLength(JSON.stringify(event));const isFirstVisible=!flushedFirstVisible&&(event.type==="delta"||event.type==="step");if(isFirstVisible){flushedFirstVisible=true;void flush().catch(error=>{log(String(error));abort.abort();});return;}if(bytes>=256*1024||pending.length>=128)await flush();else if(!sending&&!timer)timer=setTimeout(()=>{void flush().catch(error=>{log(String(error));abort.abort();});},FLUSH_MS);},flush};
}

/** Plan item 12: set by the adapter once the harness takes instructions into the running turn. */
type Steering = { steer: ((text: string) => Promise<void>) | null };

function watchCancel(runId: string, abort: AbortController, steering: Steering, push: (event: TurnEvent) => Promise<void>): () => void {
  const stopped=new AbortController();let timer:ReturnType<typeof setTimeout>|null=null;let added=0;
  const tick=async()=>{try{
    const response=await serverFetch(`/api/runner/control?runId=${encodeURIComponent(runId)}&steerable=${steering.steer?1:0}`,{signal:AbortSignal.any([stopped.signal,AbortSignal.timeout(8000)])});
    if(response.ok){
      const control=(await response.json()) as {cancelled?:boolean;instructions?:string[]};
      if(control.cancelled)abort.abort();
      // The server hands an instruction over only while this computer says the turn takes one.
      for(const text of control.instructions??[]){
        const id=`instruction-${++added}`;
        try{if(!steering.steer)throw new Error("The turn ended before the instruction arrived.");await steering.steer(text);await push({type:"step",id,kind:"info",title:`Instruction added: ${text.slice(0,200)}`,status:"done"});}
        catch(error){await push({type:"step",id,kind:"info",title:`Instruction not added: ${error instanceof Error?error.message:"the harness refused it"}`,status:"error"});}
      }
    }
  }catch{/* next single flight retries */}finally{if(!stopped.signal.aborted)timer=setTimeout(tick,CONTROL_MS);}};
  timer=setTimeout(tick,CONTROL_MS);return()=>{stopped.abort();if(timer)clearTimeout(timer);};
}

// A folder name comes from the server, and it stays one folder under this person's agent folder.
function safeName(value: string, fallback: string): string {
  return /^[\w-]+$/.test(value) ? value : fallback;
}

function resolveMcpShimPath(): string {
  const candidates = [
    path.join(__dirname, "agent-mcp.mjs"),
    path.resolve(__dirname, "../../scripts/agent-mcp.mjs"),
    path.join(process.cwd(), "scripts", "agent-mcp.mjs"),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

function mcpShim(toolToken: string, timingFile: string, toolsScope: string) {
  return {
    command: process.execPath,
    args: [resolveMcpShimPath()],
    env: {
      TACOS_AGENT_URL: SERVER,
      TACOS_AGENT_TOKEN: toolToken,
      TACOS_TIMING_FILE: timingFile,
      TACOS_AGENT_TOOLS_SCOPE: toolsScope,
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    },
  };
}

const MAX_TURN_FILE_BYTES = 100 * 1024 * 1024;

async function fetchTurnFiles(payload: TurnPayload, dir: string, signal: AbortSignal): Promise<TurnFile[]> {
  const files: TurnFile[] = [];
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const attachment of payload.attachments ?? []) {
    const response = await serverFetch(`/api/runner/files/${encodeURIComponent(attachment.id)}`, { signal });
    if (!response.ok) throw new Error(`Could not fetch the attached file ${attachment.name}`);
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_TURN_FILE_BYTES) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Attached file ${attachment.name} exceeds the size limit`);
    }
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > MAX_TURN_FILE_BYTES) {
      throw new Error(`Attached file ${attachment.name} exceeds the size limit`);
    }
    // Two files may share a name; the id keeps them apart.
    const folder = path.join(dir, safeName(attachment.id, "file"));
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, fileName(attachment.name, attachment.id));
    fs.writeFileSync(file, buf, { mode: 0o600 });
    files.push({ name: attachment.name, path: file });
  }
  return files;
}

async function* turnEvents(
  run: ClaimedRun,
  payload: TurnPayload,
  abort: AbortController,
  timingFile: string,
  steering: Steering
): AsyncGenerator<TurnEvent> {
  const adapter = getHarnessAdapter(payload.harness);
  if (!adapter) throw new Error(`${payload.harness} is not available on this computer`);
  const config = readConfig();
  // Shared-agent runs NEVER mount host personal project folders: they always run inside
  // their own dedicated sandbox directory wrapped with OS-level filesystem isolation.
  let cwd: string;
  if (payload.sharedSandbox) {
    cwd = prepareSharedAgentWorkdir({
      agentId: payload.sharedSandbox.agentId,
      runId: payload.sharedSandbox.runId || run.id,
    });
  } else {
    const fallbackDir = path.join(
      process.env.TACOS_RUNNER_DIR || path.join(os.homedir(), ".tacos"),
      "agent",
      safeName(run.workspaceId, "workspace"),
      safeName(payload.projectId, "general"),
      // One folder per conversation, so its brief file (decision 8) is never another thread's.
      safeName(payload.threadId, "thread")
    );
    // A missing cwd makes spawn report ENOENT for the binary, on every harness's first turn here.
    fs.mkdirSync(fallbackDir, { recursive: true });
    const workdir = resolveProjectWorkdir({
      fallbackDir,
      projectId: payload.projectId,
      threadId: payload.threadId,
      mount: config.projectMounts?.[payload.projectId] ?? null,
    });
    cwd = workdir.cwd;
  }
  // Plan item 22 + v3.1.32: resolve team mounted skills, personal pinned local skills, and explicit @skill mentions for ALL harnesses.
  const baseTeamSkills = payload.mountedSkills ?? [];
  const existingSlugs = new Set(baseTeamSkills.map((s) => s.slug.toLowerCase()));
  const allLocalSkills = payload.sharedSandbox ? [] : await listLocalSkills();
  const pinnedLocalRunSkills: RunSkill[] = [];
  if (!payload.sharedSandbox && payload.pinnedLocalSkills?.length) {
    for (const slug of payload.pinnedLocalSkills) {
      if (existingSlugs.has(slug.toLowerCase())) continue;
      const runSkill = localSkillToRunSkill(slug);
      if (runSkill && !existingSlugs.has(runSkill.slug.toLowerCase())) {
        existingSlugs.add(runSkill.slug.toLowerCase());
        pinnedLocalRunSkills.push(runSkill);
      }
    }
  }
  const mentionedLocal =
    !payload.sharedSandbox && payload.message.includes("@") ? skillsInText(payload.message, allLocalSkills) : [];
  const mentionedLocalRunSkills: RunSkill[] = [];
  for (const item of mentionedLocal) {
    const runSkill = localSkillToRunSkill(item.path);
    if (!runSkill) continue;
    mentionedLocalRunSkills.push(runSkill);
    if (!existingSlugs.has(runSkill.slug.toLowerCase())) {
      existingSlugs.add(runSkill.slug.toLowerCase());
    }
  }
  const combinedRunSkills: RunSkill[] = [...baseTeamSkills, ...pinnedLocalRunSkills];
  const combinedSlugs = new Set(combinedRunSkills.map((s) => s.slug.toLowerCase()));
  for (const item of mentionedLocalRunSkills) {
    if (!combinedSlugs.has(item.slug.toLowerCase())) {
      combinedSlugs.add(item.slug.toLowerCase());
      combinedRunSkills.push(item);
    }
  }
  const mounted = writeRunSkills(cwd, combinedRunSkills);
  const mentionTokens = new Set(skillMentionTokens(payload.message).map((t) => t.toLowerCase()));
  const explicitlyMentionedRunSkills: RunSkill[] = [];
  const seenMentionSlug = new Set<string>();
  for (const skill of [...baseTeamSkills, ...mentionedLocalRunSkills]) {
    const slugLower = skill.slug.toLowerCase();
    const isHit =
      mentionTokens.has(slugLower) ||
      mentionTokens.has(skill.name.toLowerCase()) ||
      mentionedLocalRunSkills.some((m) => m.slug.toLowerCase() === slugLower);
    if (isHit && !seenMentionSlug.has(slugLower)) {
      seenMentionSlug.add(slugLower);
      explicitlyMentionedRunSkills.push(skill);
    }
  }
  const extraSystemParts: string[] = [];
  if (pinnedLocalRunSkills.length > 0) {
    extraSystemParts.push(skillsBrief(pinnedLocalRunSkills));
  }
  if (payload.harness !== "codex" && explicitlyMentionedRunSkills.length > 0) {
    const mentionedPrompt = mentionedSkillsPrompt(explicitlyMentionedRunSkills);
    if (mentionedPrompt) extraSystemParts.push(mentionedPrompt);
  }
  const promptWithSkills =
    extraSystemParts.length > 0
      ? {
          ...payload.prompt,
          system: [payload.prompt.system, ...extraSystemParts].filter(Boolean).join("\n\n"),
        }
      : payload.prompt;

  const keys = keysForHarness(config.endpoints, payload.harness);
  const access = accessFor(keysForHarness(config.endpoints, "pi"));
  const turnModel = await resolveTurnModel(payload.harness, payload.model, payload.effort, access);
  let skills: AgentSkill[] = [];
  if (payload.harness === "codex" && explicitlyMentionedRunSkills.length > 0) {
    const bySlug = new Map(mounted.map((w) => [w.name.toLowerCase(), w]));
    const seenPath = new Set<string>();
    for (const item of mentionedLocal) {
      if (!seenPath.has(item.path)) {
        seenPath.add(item.path);
        skills.push(item);
      }
    }
    for (const item of explicitlyMentionedRunSkills) {
      const written = bySlug.get(item.slug.toLowerCase());
      if (written && !seenPath.has(written.path) && !skills.some((s) => s.name.toLowerCase() === item.slug.toLowerCase())) {
        seenPath.add(written.path);
        skills.push({
          name: item.slug,
          path: written.path,
          description: item.description,
          scope: "workspace",
        });
      }
    }
  }
  const defaults = payload.harness === "codex" ? codexDefaults() : { model: "", effort: "" };
  let turnApproved = false;

  const fileDir = path.join(os.tmpdir(), `tacos-attached-${safeName(run.id, "run")}`);
  try {
  const attached = attachTurnFiles(payload.harness, promptWithSkills, await fetchTurnFiles(payload, fileDir, abort.signal));
  yield* adapter.openTurn({
    sessionId: payload.threadId,
    cwd,
    prompt: attached.prompt,
    images: attached.images,
    model: turnModel.model || defaults.model || null,
    effort: turnModel.effort || (!turnModel.model ? defaults.effort : "") || null,
    approval: payload.sharedSandbox && payload.approval === "full" ? "auto" : payload.approval,
    readOnly: payload.readOnly,
    sharedSandbox: payload.sharedSandbox ?? null,
    isolateAmbientMcp: payload.harness === "codex",
    skills: skills.length > 0 ? skills : undefined,
    skillDirs: mounted.length > 0 ? mounted.map((skill) => skill.dir) : undefined,
    autoApproveTools: payload.autoApproveTools,
    neverAutoApproveTools: payload.neverAutoApproveTools,
    isTurnApproved: () => turnApproved || payload.approval !== "ask",
    waitForApproval: async (request) => {
      while (!abort.signal.aborted) {
        const response = await postJson(
          "/api/runner/approval",
          { runId: run.id, requestId: request.requestId },
          abort.signal
        ).catch(() => null);
        if (!response?.ok) return "deny";
        const answer = (await response.json()) as { pending?: boolean; decision?: string; turnApproved?: boolean };
        if (answer.pending) continue;
        turnApproved = Boolean(answer.turnApproved);
        return answer.decision === "accept" ? "allow" : "deny";
      }
      return "deny";
    },
    signal: abort.signal,
    proxy: config.proxy || payload.proxy,
    keys,
    // A background run stops when it is stuck (guardTurn), not after a total time.
    timeoutMs: payload.watchdog ? NO_TOTAL_LIMIT_MS : payload.timeoutMs,
    nativeSessionId: payload.nativeSessionId ?? null,
    onSteer: (steer) => { steering.steer = steer; },
    mcp: run.toolToken
      ? mcpShim(
          run.toolToken,
          timingFile,
          `v3:${payload.projectId ? 1 : 0}:${payload.readOnly ? 1 : 0}:${payload.sharedSandbox ? 0 : 1}`
        )
      : null,
  });
  } finally {
    fs.rmSync(fileDir, { recursive: true, force: true });
  }
}

async function* sseDeltas(stream: ReadableStream<Uint8Array>): AsyncGenerator<TurnEvent> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let frame: { choices?: { delta?: { content?: unknown } }[]; error?: { message?: unknown } };
      try {
        frame = JSON.parse(data) as typeof frame;
      } catch {
        continue;
      }
      if (typeof frame.error?.message === "string") {
        yield { type: "error", message: frame.error.message };
        return;
      }
      const delta = frame.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) yield { type: "delta", text: delta };
    }
  }
}

async function* editEvents(payload: EditPayload, abort: AbortController): AsyncGenerator<TurnEvent> {
  const config = readConfig();
  if (payload.engine !== "api") {
    const proxy = config.proxy || payload.proxy;
    yield* sseDeltas(openCliStream(payload.engine, payload.prompt, { proxy, signal: abort.signal }));
    return;
  }
  const api = config.endpoints.find((endpoint) => endpoint.id === config.editProvider);
  if (!api) {
    yield { type: "error", message: "Add your API key in Settings → Model API." };
    return;
  }
  if (isAnthropicHost(api.baseUrl)) {
    yield { type: "error", message: "Anthropic's official API does not support OpenAI chat/completions. Pick an OpenAI-compatible API in Settings → Model API." };
    return;
  }
  const proxy = config.proxy || payload.proxy;
  const runEdit = (reasoningCompat: boolean) =>
    proxiedEndpointFetch(
      `${api.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${api.apiKey}` },
        body: JSON.stringify({
          model: config.editModel,
          messages: payload.messages,
          stream: true,
          ...(reasoningCompat
            ? { max_completion_tokens: payload.maxTokens ?? 2_500 }
            : { temperature: payload.temperature ?? 0.4, max_tokens: payload.maxTokens ?? 2_500 }),
          ...(payload.json ? { response_format: { type: "json_object" } } : {}),
        }),
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
      },
      { allowLoopback: true, proxy }
    );
  let response = await runEdit(false);
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 300);
    if (response.status === 400 && /max_completion_tokens|unsupported[_\s-]*parameter.*(max_tokens|temperature)/i.test(detail)) {
      response = await runEdit(true);
    } else {
      yield { type: "error", message: `AI provider error (${response.status}) ${detail}`.trim() };
      return;
    }
  }
  if (!response.ok || !response.body) {
    const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 300);
    yield { type: "error", message: `AI provider error (${response.status}) ${detail}`.trim() };
    return;
  }
  yield* sseDeltas(response.body);
}

// Install or Upgrade from Settings on a server: the recipe runs here, where the harness lives.
async function* recipeEvents(payload: HarnessRecipePayload): AsyncGenerator<TurnEvent> {
  const result = payload.mode === "upgrade" ? await runHarnessUpgrade(payload.harness) : await runHarnessInstall(payload.harness);
  // The next poll reports the new version, so Settings shows it as soon as the run ends.
  refresh();
  if (!result.ok) {
    yield { type: "error", message: result.message };
    return;
  }
  yield { type: "delta", text: result.message };
  yield { type: "done" };
}

// Check for updates from Settings on a server: npm is asked here, about the versions installed here.
async function* updateEvents(payload: HarnessUpdatesPayload): AsyncGenerator<TurnEvent> {
  const { listHarnessDetect } = await import("@/lib/harness/registry");
  const { checkAllHarnessUpdates } = await import("@/lib/harness/update-check");
  const current = Object.fromEntries(listHarnessDetect().map((row) => [row.id, row.version]));
  yield { type: "delta", text: JSON.stringify(await checkAllHarnessUpdates(current, payload.force)) };
  yield { type: "done" };
}

// Local skill operations requested by the server (refresh, share-read, write/install to ~/.agents/skills).
async function* skillOpEvents(payload: SkillOpPayload): AsyncGenerator<TurnEvent> {
  if (payload.op === "refresh") {
    invalidateLocalSkillsCache();
    const skills = await listLocalSkills({ force: true });
    refresh();
    yield { type: "delta", text: JSON.stringify({ count: skills.length }) };
    yield { type: "done" };
    return;
  }
  if (payload.op === "read") {
    const folder = readLocalSkillFolder(payload.name);
    if (!folder) {
      yield { type: "error", message: `Local skill “${payload.name}” was not found on this computer.` };
      return;
    }
    yield { type: "delta", text: JSON.stringify(folder) };
    yield { type: "done" };
    return;
  }
  if (payload.op === "write") {
    const written = writeLocalSkillFolder({
      name: payload.name,
      slug: payload.slug,
      description: payload.description,
      files: payload.files,
    });
    invalidateLocalSkillsCache();
    refresh();
    yield {
      type: "delta",
      text: JSON.stringify({
        slug: written.slug,
        name: written.name,
        description: written.description,
        path: shortenHomePath(written.path),
      }),
    };
    yield { type: "done" };
    return;
  }
  if (payload.op === "install") {
    const installed = await installExternalSkillToLocal({
      source: payload.source,
      name: payload.name,
    });
    invalidateLocalSkillsCache();
    refresh();
    yield {
      type: "delta",
      text: JSON.stringify({
        slug: installed.slug,
        name: installed.name,
        description: installed.description,
        path: shortenHomePath(installed.path),
        sourceUrl: installed.sourceUrl,
      }),
    };
    yield { type: "done" };
    return;
  }
  yield { type: "error", message: "Unsupported skill operation." };
}

async function execute(run: ClaimedRun): Promise<void> {
  const abort = new AbortController();
  const timer = turnTimer();
  const timingFile = path.join(os.tmpdir(), `tacos-tool-timing-${safeName(run.id, "run")}.jsonl`);
  const sender = eventSender(run.id, abort, timer);
  const steering: Steering = { steer: null };
  const stopWatching = watchCancel(run.id, abort, steering, (event) => sender.push(event));
  log(`run ${run.id}: ${run.payload.kind} started`);
  try {
    const events =
      run.payload.kind === "turn"
        ? run.payload.watchdog
          ? guardTurn(turnEvents(run, run.payload, abort, timingFile, steering), abort, BACKGROUND_LIMITS)
          : turnEvents(run, run.payload, abort, timingFile, steering)
        : run.payload.kind === "edit"
          ? editEvents(run.payload, abort)
          : run.payload.kind === "harness-recipe"
            ? recipeEvents(run.payload)
            : run.payload.kind === "harness-updates"
              ? updateEvents(run.payload)
              : run.payload.kind === "skill-op"
                ? skillOpEvents(run.payload)
                : (async function* () {
              // A delegation payload is replaced by beginDelegation before it reaches a runner.
              yield { type: "error" as const, message: "This delegated run was not prepared on the server." };
            })();
    let sentTerminal = false;
    for await (const event of events) {
      timer.event(event);
      await sender.push(event);
      if (event.type === "error" || event.type === "done") {
        sentTerminal = true;
        break;
      }
    }
    if (!sentTerminal) await sender.push({ type: "done" });
  } catch (err) {
    await sender.push({ type: "error", message: err instanceof Error ? err.message : "The run failed on this computer." });
  } finally {
    if (run.payload.kind === "turn") invalidateLocalSkillsCache();
    stopWatching();
    await sender.flush();
    const harness = run.payload.kind === "turn" ? run.payload.harness : "";
    log(`run ${run.id}: finished ${JSON.stringify(writeTurnTiming(run.id, run.payload.kind, harness, timer, timingFile))}`);
  }
}

// Changing a key should show up now, not after the poll in progress runs out.
let pollAbort: AbortController | null = null;

function refresh(): void {
  cached = null;
  clearHarnessDetectCache();
  pollAbort?.abort();
}

function configuredMaxRuns(): number {
  const fromEnv = Number(process.env.TACOS_RUNNER_SLOTS);
  const fromConfig = readConfig().maxConcurrentRuns;
  const raw = Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : (typeof fromConfig === "number" ? fromConfig : 4);
  return Math.max(1, Math.min(12, Math.floor(raw) || 4));
}
const activeRuns=new Set<Promise<void>>();
let shuttingDown = false;
async function pollLoop(): Promise<void> {
  while (!shuttingDown) {
    try {
      await checkEventSpoolCapacity();
      const maxRuns = configuredMaxRuns();
      if(activeRuns.size>=maxRuns){await Promise.race(activeRuns);continue;}
      pollAbort = new AbortController();
      const response = await postJson("/api/runner/poll", { capabilities: await capabilities(), slots: maxRuns }, pollAbort.signal);
      if (response.status === 401) {
        log("the server no longer accepts this token");
        process.exit(3);
      }
      if (!response.ok) throw new Error(`poll answered ${response.status}`);
      const { run } = (await response.json()) as { run: ClaimedRun | null };
      if(run){const work=execute(run).catch(error=>log(String(error))).finally(()=>activeRuns.delete(work));activeRuns.add(work);}
    } catch (err) {
      if (!pollAbort?.signal.aborted && !shuttingDown) {
        log(err instanceof Error ? err.message : "poll failed");
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }
}

const shutdown = () => {
  shuttingDown = true;
  pollAbort?.abort();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

if (!SERVER || !TOKEN) {
  log("TACOS_RUNNER_URL and TACOS_RUNNER_TOKEN are required");
  process.exit(2);
}

const parentPort = (process as unknown as { parentPort?: { on(event: "message", listener: (message: { data: unknown }) => void): void } }).parentPort;
parentPort?.on("message", ({ data }) => {
  if (data === "refresh") refresh();
});
process.on("SIGUSR1", refresh);

void recoverEventBatches(SERVER,async body=>{const response=await serverFetch("/api/runner/events",{method:"POST",body,signal:AbortSignal.timeout(8000)});return response.ok?{ok:true,...await response.json()}:{ok:false};}).catch(error=>log(String(error))).finally(()=>void pollLoop());
