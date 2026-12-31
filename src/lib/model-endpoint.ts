/** Rules for one model API, shared by the database store and a member computer's own file. */
import dns from "node:dns/promises";
import net from "node:net";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { upstreamProxy } from "./cli-agents";
import type { HarnessId, HarnessKeys } from "./harness/types";
import { isServerMode } from "./server-mode";
import { TacosError } from "./tacos-error";

const MAX_KEY = 4_000;
const MAX_MODEL = 120;
const MAX_LABEL = 60;
export const MAX_ENDPOINTS = 20;
const MAX_MODELS = 200;
const VERIFY_TIMEOUT_MS = 10_000;
const CHAT_PROBE_TIMEOUT_MS = 18_000;
const MAX_PROBE_BYTES = 2 * 1024 * 1024;
// Anthropic's own API always speaks its Messages format and takes the key in x-api-key.
export const ANTHROPIC_HOST = "api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";

/** How a service takes the key in Anthropic's format: x-api-key, or Authorization: Bearer. */
export type AnthropicAuth = "api-key" | "bearer";

/**
 * `anthropic`: the API speaks Anthropic's Messages format (its own address, or a gateway that
 * answers /messages the Anthropic way). Only such an API can run Claude Code.
 * `anthropicUrl`: a separate address for that format, as Claude Code's ANTHROPIC_BASE_URL takes it
 * (DeepSeek, Kimi and others serve it under another path than their OpenAI one).
 */
export type OwnApi = {
  id: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
  anthropic?: boolean;
  anthropicUrl?: string;
  anthropicAuth?: AnthropicAuth;
};

/** One protocol channel's real test outcome (OpenAI chat/completions or Anthropic messages). */
export type ChannelTest = {
  ok: boolean;
  ms: number | null;
  status?: number;
  model?: string;
  message: string;
};

/** The last Test of an API, kept with it so the row can show real usability and per-channel details. */
export type EndpointTest = {
  at: string;
  ok: boolean;
  ms: number | null;
  message: string;
  modelsCount?: number | null;
  modelTested?: string;
  staleModels?: string[];
  openai?: ChannelTest;
  anthropic?: ChannelTest;
};

/** Result of fetching models from an endpoint (including unsaved form drafts). */
export type ModelDiscoveryResult = {
  models: string[];
  listed: boolean;
  anthropic: boolean;
  anthropicAuth: AnthropicAuth | "";
  suggestedBaseUrl?: string;
  message?: string;
};

/** Result of testing one concrete model with a minimal real inference request. */
export type ModelTestResult = {
  model: string;
  ok: boolean;
  ms: number | null;
  message: string;
  openai?: ChannelTest;
  anthropic?: ChannelTest;
};

export type EndpointProbeOptions = {
  allowLoopback?: boolean;
  proxy?: string;
};

/** The key a model server on this computer gets when it asks for none (Ollama, LM Studio). */
export const LOCAL_KEY = "__tacos_local_no_key__";

const NON_CHAT_MODEL_RE =
  /(^|[/:_-])(embedding|embed|bge|e5-|text-similarity|whisper|tts|speech|transcribe|audio-preview|realtime|dall-e|gpt-image|imagen|flux|stable-diffusion|sdxl|cogview|wanx|midjourney|sora|veo|seedance|moderation|omni-moderation|rerank|babbage-002|davinci-002)($|[/:_.-])/i;

const SPECIALIZED_CHAT_MODEL_RE =
  /(^|[/:_-])(auto-review|review|reviewer|reserve|reserved|canary|shadow|internal|eval|judge|guard|shield|classifier|classify|router|deep-research)($|[/:_.-])/i;

/** Obvious non-chat models (embeddings, image, audio, moderation, rerank) that fail chat completions. */
export function isLikelyNonChatModel(modelId: string): boolean {
  return NON_CHAT_MODEL_RE.test(modelId.trim());
}

/** Utility or specialized chat variants (e.g. codex-auto-review, *-reserve) that should not be auto-picked as the default general model. */
export function isSpecializedModel(modelId: string): boolean {
  return SPECIALIZED_CHAT_MODEL_RE.test(modelId.trim());
}

/** Puts general chat models first, then specialized chat models, then non-chat models while preserving relative order. */
export function sortChatModelsFirst(models: string[]): string[] {
  const unique = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  const general: string[] = [];
  const specialized: string[] = [];
  const other: string[] = [];
  for (const model of unique) {
    if (isLikelyNonChatModel(model)) other.push(model);
    else if (isSpecializedModel(model)) specialized.push(model);
    else general.push(model);
  }
  return [...general, ...specialized, ...other];
}

/** Picks the first general chat model from a list, falling back to specialized chat models, then the first entry. */
export function pickDefaultChatModel(models: string[]): string {
  const unique = models.map((m) => m.trim()).filter(Boolean);
  return (
    unique.find((model) => !isLikelyNonChatModel(model) && !isSpecializedModel(model)) ??
    unique.find((model) => !isLikelyNonChatModel(model)) ??
    unique[0] ??
    ""
  );
}

export function isAnthropicHost(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return parsed.protocol === "https:" && parsed.hostname === ANTHROPIC_HOST;
  } catch {
    return false;
  }
}

/** Whether this API accepts OpenAI Chat Completions (Anthropic's official host only speaks Messages). */
export function speaksOpenAi(api: { baseUrl: string }): boolean {
  return !isAnthropicHost(api.baseUrl);
}

function ipv4Bytes(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isBlockedIp(raw: string, allowLoopback: boolean): boolean {
  const ip = raw.replace(/^\[|\]$/g, "").toLowerCase();
  const kind = net.isIP(ip);
  if (kind === 4) {
    const b = ipv4Bytes(ip)!;
    // Unspecified, link-local / cloud metadata, multicast/reserved.
    if (b[0] === 0) return true;
    if (b[0] === 169 && b[1] === 254) return true;
    if (b[0] >= 224) return true;
    // Loopback.
    if (b[0] === 127) return !allowLoopback;
    // RFC1918 / CGNAT private ranges blocked when loopback/private endpoints are disabled.
    if (!allowLoopback) {
      if (b[0] === 10) return true;
      if (b[0] === 172 && b[1] >= 16 && b[1] <= 31) return true;
      if (b[0] === 192 && b[1] === 168) return true;
      if (b[0] === 100 && b[1] >= 64 && b[1] <= 127) return true;
    }
    return false;
  }
  if (kind === 6) {
    if (ip === "::") return true;
    if (ip.startsWith("::ffff:")) return isBlockedIp(ip.slice(7), allowLoopback);
    if (ip === "::1") return !allowLoopback;
    if (ip.startsWith("fe80:") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) return true;
    if (ip.startsWith("ff")) return true;
    if (ip.startsWith("fd00:ec2:")) return true;
    if (!allowLoopback && (ip.startsWith("fc") || ip.startsWith("fd"))) return true;
    return false;
  }
  return false;
}

/** Rejects metadata, unspecified, and (in server mode unless opted in) loopback/private model URLs. */
export async function assertSafeEndpointUrl(rawUrl: string, options: { allowLoopback?: boolean } = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new TacosError("Enter the API's full address, starting with http:// or https://");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TacosError("Enter the API's full address, starting with http:// or https://");
  }
  const allowLoopback =
    options.allowLoopback ??
    (!isServerMode() || process.env.TACOS_ALLOW_PRIVATE_MODEL_URLS === "1");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "metadata.google.internal" || host === "metadata.goog") {
    throw new TacosError("That endpoint address is not allowed", 400);
  }
  if (net.isIP(host)) {
    if (isBlockedIp(host, allowLoopback)) {
      throw new TacosError("That endpoint address is not allowed", 400);
    }
    return url;
  }
  if (host === "localhost" && !allowLoopback) {
    throw new TacosError("That endpoint address is not allowed", 400);
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const rec of records) {
      if (isBlockedIp(rec.address, allowLoopback)) {
        throw new TacosError("That endpoint address is not allowed", 400);
      }
    }
  } catch (err) {
    if (err instanceof TacosError) throw err;
    // Let unresolvable hosts fail cleanly during fetch/probe.
  }
  return url;
}

const proxyAgents = new Map<string, ProxyAgent>();

function proxyAgentFor(url: string, explicitProxy?: string): ProxyAgent | undefined {
  if (isLocalAddress(url)) return undefined;
  const proxyUrl = upstreamProxy(explicitProxy ?? "");
  if (!/^https?:\/\//i.test(proxyUrl)) return undefined;
  let agent = proxyAgents.get(proxyUrl);
  if (!agent) {
    if (proxyAgents.size >= 8) {
      const oldest = proxyAgents.keys().next().value;
      if (oldest) {
        const old = proxyAgents.get(oldest);
        proxyAgents.delete(oldest);
        void old?.close();
      }
    }
    agent = new ProxyAgent(proxyUrl);
    proxyAgents.set(proxyUrl, agent);
  }
  return agent;
}

/**
 * SSRF-checked fetch that respects the workspace proxy, env proxy, and macOS system proxy
 * (for non-loopback endpoints). Used by probes, tests, inline edits, and the API agent.
 */
export async function proxiedEndpointFetch(
  url: string,
  init: RequestInit,
  options?: EndpointProbeOptions
): Promise<Response> {
  await assertSafeEndpointUrl(url, options);
  const dispatcher = proxyAgentFor(url, options?.proxy);
  if (!dispatcher) {
    return fetch(url, { ...init, redirect: "error" });
  }
  const response = await undiciFetch(url, {
    ...(init as unknown as Parameters<typeof undiciFetch>[1]),
    redirect: "error",
    dispatcher,
  });
  return response as unknown as Response;
}

async function readBoundedText(response: Response, maxBytes = MAX_PROBE_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response body exceeded size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Whether Claude Code can run on this API. */
export function speaksAnthropic(api: { baseUrl: string; anthropic?: boolean }): boolean {
  return Boolean(api.anthropic) || isAnthropicHost(api.baseUrl);
}

/** A model server on this computer: it needs no key. */
export function isLocalAddress(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("127.");
  } catch {
    return false;
  }
}

/** The address Claude Code is given for this API, in ANTHROPIC_BASE_URL's form. */
export function claudeAddress(api: { baseUrl: string; anthropicUrl?: string }): string {
  return api.anthropicUrl || anthropicBaseUrl(api.baseUrl);
}

/** The address Claude Code calls: the API's own, without the /v1 it adds itself. */
export function anthropicBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/v1\/?$/, "");
}

function unwrapErrorReason(detail: string): string {
  const trimmed = detail.trim();
  if (!trimmed) return "";
  if (/^<!doctype|^<html/i.test(trimmed)) return "";
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: string | { message?: unknown; type?: unknown; code?: unknown };
      message?: unknown;
      msg?: unknown;
      detail?: unknown;
    };
    const raw =
      typeof parsed.error === "string"
        ? parsed.error
        : parsed.error && typeof parsed.error === "object"
          ? parsed.error.message
          : parsed.message ?? parsed.msg ?? parsed.detail;
    if (typeof raw === "string" && raw.trim()) {
      return raw.replace(/\s+/g, " ").trim().slice(0, 220);
    }
  } catch {
    // Plain text error body
  }
  return trimmed.replace(/\s+/g, " ").slice(0, 220);
}

function looksLikeHtml(text: string, contentType: string | null): boolean {
  if (contentType && /text\/html/i.test(contentType)) return true;
  return /^\s*(<!doctype\s+html|<html[\s>])/i.test(text);
}

function isQuotaError(status: number, reason: string): boolean {
  return (
    status === 402 ||
    /insufficient[_\s-]*(quota|balance|credit|fund)|quota\s*exceeded|out of credit|credit balance|余额不足|额度不足|欠费/i.test(reason)
  );
}

function isAuthError(status: number, reason: string): boolean {
  return (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|invalid[_\s-]*api[_\s-]*key|incorrect api key|authentication[_\s-]*error|unauthorized|无效的令牌|无效的\s*api\s*key/i.test(reason)
  );
}

function isModelUnavailableError(status: number, reason: string): boolean {
  if (status === 404 && /model|not[\s_-]*found|does not exist|无可用渠道|渠道/i.test(reason)) return true;
  return /model[_\s-]*not[_\s-]*found|model\s+.*(does not exist|not found|not supported|unavailable)|无可用渠道|不支持该模型|模型不存在/i.test(reason);
}

function describeFetchError(err: unknown): string {
  if (err instanceof TacosError) return err.message;
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    const code = cause?.code ?? (err as { code?: string }).code ?? "";
    const msg = `${err.message} ${cause?.message ?? ""}`;
    if (err.name === "TimeoutError" || err.name === "AbortError" || /timed?\s*out/i.test(msg)) {
      return "Connection timed out — check the network or proxy settings";
    }
    if (/redirect/i.test(msg)) {
      return "The address redirected to another URL; enter the final address";
    }
    if (code === "ECONNREFUSED" || /ECONNREFUSED/.test(msg)) {
      return "Connection refused — check that the service is running";
    }
    if (code === "ENOTFOUND" || /ENOTFOUND/.test(msg)) {
      return "Host not found — check the API address and DNS/proxy";
    }
    if (/CERT|TLS|SSL/i.test(code) || /certificate|TLS|SSL/i.test(msg)) {
      return "TLS/certificate error connecting to the API";
    }
  }
  return "Could not reach the API — check the address, network, or proxy";
}

function describeHttpError(status: number, detail: string, context: { model?: string; kind: "models" | "chat" | "messages" }): string {
  const reason = unwrapErrorReason(detail);
  const suffix = reason ? ` (${reason})` : "";
  if (isAuthError(status, reason)) {
    return context.kind === "messages"
      ? `The Anthropic address rejected this API key${suffix}`
      : `The service rejected this API key${suffix}`;
  }
  if (isQuotaError(status, reason)) {
    return `The API account has insufficient balance or quota${suffix}`;
  }
  if (context.model && isModelUnavailableError(status, reason)) {
    return `Model "${context.model}" is unavailable on this API${suffix}`;
  }
  if (status === 404) {
    if (context.kind === "models") return "Model list endpoint not found (HTTP 404)";
    if (context.kind === "messages") return "Anthropic messages endpoint not found (HTTP 404)";
    return "Chat endpoint not found (HTTP 404) — check whether the address needs /v1";
  }
  if (status === 429) {
    return `The service is rate-limiting this API key (HTTP 429)${suffix}`;
  }
  if (status >= 500) {
    return `The service returned a server error (HTTP ${status})${suffix}`;
  }
  return reason ? `API error (HTTP ${status}): ${reason}` : `API error (HTTP ${status})`;
}

/**
 * Extracts model ids from OpenAI `{ data: [{ id }] }`, Ollama/Gemini `{ models: [{ id | name }] }`,
 * or plain string arrays. Returns `null` when the payload is not a model list at all (e.g. `{}`).
 */
function extractModelIds(parsed: unknown): string[] | null {
  if (!parsed || typeof parsed !== "object") return null;
  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else {
    const obj = parsed as { data?: unknown; models?: unknown };
    if (Array.isArray(obj.data)) list = obj.data;
    else if (Array.isArray(obj.models)) list = obj.models;
  }
  if (!list) return null;
  const ids: string[] = [];
  for (const entry of list) {
    if (typeof entry === "string" && entry.trim()) {
      ids.push(entry.trim());
    } else if (entry && typeof entry === "object") {
      const item = entry as { id?: unknown; name?: unknown; model?: unknown };
      const raw =
        typeof item.id === "string"
          ? item.id
          : typeof item.model === "string"
            ? item.model
            : typeof item.name === "string"
              ? item.name
              : "";
      const cleaned = raw.trim();
      if (cleaned) ids.push(cleaned);
    }
  }
  return [...new Set(ids)];
}

// "unknown" means the service gave no usable answer, which says nothing about the key: this server
// may need a proxy, or the service may have no model list.
type Probe = {
  result: "ok" | "rejected" | "unknown";
  models: string[];
  status?: number;
  error?: string;
  auth?: AnthropicAuth;
};

async function probeUrl(
  url: string,
  headers: Record<string, string>,
  auth: AnthropicAuth,
  options?: EndpointProbeOptions
): Promise<Probe> {
  try {
    const response = await proxiedEndpointFetch(
      url,
      {
        headers,
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      },
      options
    );
    const text = await readBoundedText(response);
    const reason = unwrapErrorReason(text);
    if (isAuthError(response.status, reason)) {
      return { result: "rejected", models: [], status: response.status, error: describeHttpError(response.status, text, { kind: "models" }), auth };
    }
    if (!response.ok) {
      return { result: "unknown", models: [], status: response.status, error: describeHttpError(response.status, text, { kind: "models" }), auth };
    }
    if (looksLikeHtml(text, response.headers.get("content-type"))) {
      return { result: "unknown", models: [], status: response.status, error: "The address returned a web page instead of an API response", auth };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { result: "unknown", models: [], status: response.status, error: "The address did not return valid JSON", auth };
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as { error?: unknown }).error) {
      const errMsg = unwrapErrorReason(text);
      if (isAuthError(200, errMsg)) {
        return { result: "rejected", models: [], status: 200, error: `The service rejected this API key (${errMsg})`, auth };
      }
      return { result: "unknown", models: [], status: 200, error: errMsg || "The service returned an error", auth };
    }
    const models = extractModelIds(parsed);
    if (models === null) {
      return { result: "unknown", models: [], status: response.status, error: "The address did not return a model list", auth };
    }
    return { result: "ok", models: sortChatModelsFirst(models), status: response.status, auth };
  } catch (err) {
    return { result: "unknown", models: [], error: describeFetchError(err), auth };
  }
}

async function probeWith(
  baseUrl: string,
  headers: Record<string, string>,
  auth: AnthropicAuth,
  options?: EndpointProbeOptions
): Promise<Probe> {
  return probeUrl(`${baseUrl}/models`, headers, auth, options);
}

type MessagesProbe = {
  verdict: "yes" | "no" | "rejected";
  status?: number;
  error?: string;
};

/**
 * Whether the service runs Anthropic's Messages API for this key. An empty request names no model,
 * so nothing is generated or billed: an Anthropic-format service refuses it as an
 * invalid_request_error. A model list cannot tell: some gateways list models in both shapes and
 * still refuse /messages.
 */
async function answersMessagesWith(
  url: string,
  headers: Record<string, string>,
  options?: EndpointProbeOptions
): Promise<MessagesProbe> {
  try {
    const response = await proxiedEndpointFetch(
      url,
      {
        method: "POST",
        headers: { ...headers, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      },
      options
    );
    const text = await readBoundedText(response, 128 * 1024);
    const reason = unwrapErrorReason(text);
    if (isAuthError(response.status, reason)) {
      return { verdict: "rejected", status: response.status, error: describeHttpError(response.status, text, { kind: "messages" }) };
    }
    if (isQuotaError(response.status, reason)) {
      return { verdict: "rejected", status: response.status, error: describeHttpError(response.status, text, { kind: "messages" }) };
    }
    if (response.ok) {
      // Local Anthropic-compatible servers (e.g. llama-server) can accept `{}` and immediately
      // return HTTP 200 `{ type: "message", content: [...] }` instead of a 400 validation error.
      try {
        const okBody = JSON.parse(text) as { type?: unknown; content?: unknown; error?: unknown };
        if (
          okBody &&
          typeof okBody === "object" &&
          okBody.type !== "error" &&
          !okBody.error &&
          (okBody.type === "message" || Array.isArray(okBody.content))
        ) {
          return { verdict: "yes", status: response.status };
        }
      } catch {
        // Fall through to non-Anthropic handling below.
      }
    }
    if (response.status !== 400 && response.status !== 422) {
      return { verdict: "no", status: response.status, error: describeHttpError(response.status, text, { kind: "messages" }) };
    }
    let body: { type?: unknown; error?: { type?: unknown; message?: unknown } | string; message?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return { verdict: "no", status: response.status, error: "The Anthropic address did not return valid JSON" };
    }
    const errObj = body.error && typeof body.error === "object" ? body.error : null;
    const errMsg = typeof errObj?.message === "string" ? errObj.message : typeof body.message === "string" ? body.message : "";
    const looksAnthropic =
      (body.type === "error" && errObj?.type === "invalid_request_error") ||
      (body.type === "error" && /model|messages|max_tokens|required|field/i.test(errMsg)) ||
      (errObj?.type === "invalid_request_error" && /model|messages|max_tokens|required/i.test(errMsg));
    if (looksAnthropic) return { verdict: "yes", status: response.status };
    return { verdict: "no", status: response.status, error: describeHttpError(response.status, text, { kind: "messages" }) };
  } catch (err) {
    return { verdict: "no", error: describeFetchError(err) };
  }
}

async function detectBaseAnthropicAuth(
  baseUrl: string,
  key: string,
  options?: EndpointProbeOptions
): Promise<AnthropicAuth | null> {
  const url = `${baseUrl}/messages`;
  const apiKey = await answersMessagesWith(url, { "x-api-key": key }, options);
  if (apiKey.verdict === "yes") return "api-key";
  const bearer = await answersMessagesWith(url, { Authorization: `Bearer ${key}` }, options);
  if (bearer.verdict === "yes") return "bearer";
  return null;
}

type AnthropicAuthCheck =
  | { ok: true; auth: AnthropicAuth; confirmed: boolean }
  | { ok: false; rejected: boolean; error: string };

/**
 * How a separate Anthropic address takes this key: x-api-key first, then Bearer (OpenRouter and
 * local servers document ANTHROPIC_AUTH_TOKEN). Never treats a 404/500/unreachable address as valid!
 */
async function checkAnthropicAuth(
  anthropicUrl: string,
  key: string,
  options?: EndpointProbeOptions
): Promise<AnthropicAuthCheck> {
  const url = `${anthropicUrl}/v1/messages`;
  const apiKey = await answersMessagesWith(url, { "x-api-key": key }, options);
  if (apiKey.verdict === "yes") return { ok: true, auth: "api-key", confirmed: true };
  const bearer = await answersMessagesWith(url, { Authorization: `Bearer ${key}` }, options);
  if (bearer.verdict === "yes") return { ok: true, auth: "bearer", confirmed: true };
  if (apiKey.verdict === "rejected" && bearer.verdict === "rejected") {
    return { ok: false, rejected: true, error: apiKey.error || bearer.error || "The Anthropic address rejected this API key" };
  }
  if (apiKey.verdict === "rejected" && bearer.verdict === "no") {
    return { ok: false, rejected: false, error: bearer.error || apiKey.error || "No usable answer from the Anthropic-format address" };
  }
  if (bearer.verdict === "rejected" && apiKey.verdict === "no") {
    return { ok: false, rejected: false, error: apiKey.error || bearer.error || "No usable answer from the Anthropic-format address" };
  }
  return {
    ok: false,
    rejected: false,
    error: apiKey.error || bearer.error || "No answer from the Anthropic-format address",
  };
}

// Anthropic's own API takes the key in x-api-key. Elsewhere Bearer comes first; a service that
// turns it down (or rejects Bearer auth with 400) gets one more try the Anthropic way.
async function probe(baseUrl: string, key: string, options?: EndpointProbeOptions): Promise<Probe> {
  const anthropicHeaders = { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION };
  if (isAnthropicHost(baseUrl)) return probeWith(baseUrl, anthropicHeaders, "api-key", options);
  const bearer = await probeWith(baseUrl, { Authorization: `Bearer ${key}` }, "bearer", options);
  if (bearer.result === "ok") return bearer;
  if (bearer.result === "rejected" || bearer.status === 400) {
    const xKey = await probeWith(baseUrl, anthropicHeaders, "api-key", options);
    if (xKey.result === "ok") return xKey;
    if (bearer.result === "rejected") return xKey.result === "rejected" ? xKey : bearer;
  }
  return bearer;
}

/**
 * Probes models with helpful fallbacks (missing /v1, Ollama /api/tags, separate anthropicUrl /v1/models)
 * without ever rewriting the URL silently unless the caller chooses to apply suggestedBaseUrl.
 */
async function probeWithFallbacks(
  baseUrl: string,
  key: string,
  anthropicUrl: string,
  options?: EndpointProbeOptions
): Promise<{ probe: Probe; suggestedBaseUrl?: string }> {
  const primary = await probe(baseUrl, key, options);
  if (primary.result === "ok" && primary.models.length > 0) {
    return { probe: primary };
  }
  if (primary.result === "rejected") {
    return { probe: primary };
  }
  // If user entered a bare host without /v1 (e.g. https://relay.example.com), try /v1/models.
  if (!/\/(v\d+[a-z0-9-]*|openai)$/i.test(baseUrl)) {
    const withV1 = `${baseUrl}/v1`;
    const retry = await probe(withV1, key, options);
    if (retry.result === "ok" && retry.models.length > 0) {
      return { probe: retry, suggestedBaseUrl: withV1 };
    }
    if (retry.result === "rejected") {
      return { probe: retry };
    }
  }
  // Local Ollama native fallback: /api/tags
  if (isLocalAddress(baseUrl)) {
    try {
      const origin = new URL(baseUrl).origin;
      const ollama = await probeUrl(`${origin}/api/tags`, {}, "bearer", options);
      if (ollama.result === "ok" && ollama.models.length > 0) {
        return { probe: ollama };
      }
    } catch {
      // ignore
    }
  }
  // If a separate Anthropic URL is provided, try listing its /v1/models too.
  if (anthropicUrl) {
    const anth = await probe(`${anthropicUrl}/v1`, key, options);
    if (anth.result === "ok" && anth.models.length > 0) {
      return { probe: anth };
    }
  }
  return { probe: primary };
}

/** Real minimal OpenAI Chat Completions probe (`max_tokens: 1`) to verify key, quota, endpoint & model. */
async function probeOpenAiChat(
  baseUrl: string,
  key: string,
  model: string,
  options?: EndpointProbeOptions
): Promise<ChannelTest> {
  const url = `${baseUrl}/chat/completions`;
  const started = Date.now();
  const runOnce = async (useMaxCompletionTokens: boolean) => {
    const body = useMaxCompletionTokens
      ? { model, messages: [{ role: "user", content: "hi" }], max_completion_tokens: 16, stream: false }
      : { model, messages: [{ role: "user", content: "hi" }], max_tokens: 1, stream: false };
    return proxiedEndpointFetch(
      url,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(CHAT_PROBE_TIMEOUT_MS),
      },
      options
    );
  };

  try {
    let response = await runOnce(false);
    let text = await readBoundedText(response, 256 * 1024);
    if (response.status === 400 && /max_completion_tokens|unsupported[_\s-]*parameter.*max_tokens/i.test(text)) {
      response = await runOnce(true);
      text = await readBoundedText(response, 256 * 1024);
    }
    const ms = Date.now() - started;
    if (!response.ok) {
      return {
        ok: false,
        ms,
        status: response.status,
        model,
        message: describeHttpError(response.status, text, { model, kind: "chat" }),
      };
    }
    if (looksLikeHtml(text, response.headers.get("content-type"))) {
      return { ok: false, ms, status: response.status, model, message: "The address returned a web page instead of an API response" };
    }
    let parsed: {
      error?: unknown;
      choices?: unknown;
      output?: unknown;
      content?: unknown;
    };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      return { ok: false, ms, status: response.status, model, message: "The chat endpoint did not return valid JSON" };
    }
    // Many relays wrap errors in HTTP 200 `{ error: { message: "..." } }`.
    if (parsed.error) {
      const reason = unwrapErrorReason(text);
      if (isAuthError(200, reason)) {
        return { ok: false, ms, status: 200, model, message: `The service rejected this API key (${reason})` };
      }
      if (isQuotaError(200, reason)) {
        return { ok: false, ms, status: 200, model, message: `The API account has insufficient balance or quota (${reason})` };
      }
      if (isModelUnavailableError(200, reason)) {
        return { ok: false, ms, status: 200, model, message: `Model "${model}" is unavailable on this API (${reason})` };
      }
      return { ok: false, ms, status: 200, model, message: reason || "The service returned an error" };
    }
    const hasReply =
      (Array.isArray(parsed.choices) && parsed.choices.length > 0) ||
      (Array.isArray(parsed.output) && parsed.output.length > 0) ||
      typeof parsed.content === "string";
    if (!hasReply) {
      return { ok: false, ms, status: response.status, model, message: "The chat endpoint returned an empty or unrecognized response" };
    }
    return { ok: true, ms, status: response.status, model, message: "" };
  } catch (err) {
    return { ok: false, ms: null, model, message: describeFetchError(err) };
  }
}

/** Real minimal Anthropic Messages probe (`max_tokens: 1`) to verify key, quota, endpoint & model. */
async function probeAnthropicMessages(
  messagesUrl: string,
  key: string,
  auth: AnthropicAuth,
  model: string,
  options?: EndpointProbeOptions
): Promise<ChannelTest> {
  const started = Date.now();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": ANTHROPIC_VERSION,
    ...(auth === "bearer" ? { Authorization: `Bearer ${key}` } : { "x-api-key": key }),
  };
  try {
    const response = await proxiedEndpointFetch(
      messagesUrl,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: "user", content: "hi" }],
        }),
        signal: AbortSignal.timeout(CHAT_PROBE_TIMEOUT_MS),
      },
      options
    );
    const text = await readBoundedText(response, 256 * 1024);
    const ms = Date.now() - started;
    if (!response.ok) {
      return {
        ok: false,
        ms,
        status: response.status,
        model,
        message: describeHttpError(response.status, text, { model, kind: "messages" }),
      };
    }
    if (looksLikeHtml(text, response.headers.get("content-type"))) {
      return { ok: false, ms, status: response.status, model, message: "The Anthropic address returned a web page instead of an API response" };
    }
    let parsed: { type?: unknown; error?: unknown; content?: unknown };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      return { ok: false, ms, status: response.status, model, message: "The Anthropic address did not return valid JSON" };
    }
    if (parsed.type === "error" || parsed.error) {
      const reason = unwrapErrorReason(text);
      return { ok: false, ms, status: 200, model, message: reason || "The Anthropic address returned an error" };
    }
    if (!Array.isArray(parsed.content) && parsed.type !== "message") {
      return { ok: false, ms, status: response.status, model, message: "The Anthropic address returned an unrecognized response" };
    }
    return { ok: true, ms, status: response.status, model, message: "" };
  } catch (err) {
    return { ok: false, ms: null, model, message: describeFetchError(err) };
  }
}

/** An Anthropic-format address as Claude Code takes it: no trailing /v1 or /messages. */
function normalizeAnthropicUrl(raw: string): string {
  return normalizeBaseUrl(raw).replace(/\/v1\/messages$/, "").replace(/\/messages$/, "").replace(/\/v1$/, "");
}

function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new TacosError("Enter the API's full address, starting with http:// or https://");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw new TacosError("Enter the API's full address, starting with http:// or https://");
  }
  return `${url.origin}${url.pathname}`.replace(/\/chat\/completions\/?$/, "").replace(/\/+$/, "");
}

/**
 * Checks a new or changed API. A blank key keeps the stored one (a model server on this computer
 * needs none), and blank models are read from the API itself. Refuses a key the service turned down.
 */
export async function checkEndpointInput(
  input: { label: string; baseUrl: string; key: string; models: string; anthropicUrl?: string },
  existing?: { baseUrl: string; apiKey: string; anthropic?: boolean; anthropicUrl?: string; anthropicAuth?: AnthropicAuth },
  options?: EndpointProbeOptions
): Promise<{
  label: string;
  baseUrl: string;
  key: string;
  models: string[];
  verified: boolean;
  anthropic: boolean;
  anthropicUrl: string;
  anthropicAuth: AnthropicAuth | "";
}> {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  await assertSafeEndpointUrl(baseUrl, options);
  const anthropicUrl = input.anthropicUrl?.trim() ? normalizeAnthropicUrl(input.anthropicUrl) : "";
  if (anthropicUrl) await assertSafeEndpointUrl(anthropicUrl, options);
  const label = input.label.trim() || new URL(baseUrl).hostname;
  if (label.length > MAX_LABEL) throw new TacosError("Name is too long");
  let key = input.key.trim();
  if (key.length > MAX_KEY) throw new TacosError("API key is too long");
  let models = [...new Set(input.models.split(/[\s,]+/).filter(Boolean))];
  const local = isLocalAddress(baseUrl) && (!anthropicUrl || isLocalAddress(anthropicUrl));
  // The stored key must not follow a changed address to a server it was never meant for.
  const sameAddress = Boolean(existing && existing.baseUrl === baseUrl && (existing.anthropicUrl ?? "") === anthropicUrl);
  if (!key && !sameAddress) {
    if (!local) throw new TacosError("API key is required");
    key = LOCAL_KEY;
  }
  const spend = key || existing?.apiKey || "";

  let verified = false;
  // Kept from before when nothing is asked of the service; the same address keeps its format.
  let anthropic = isAnthropicHost(baseUrl) || Boolean(existing?.anthropic && sameAddress);
  let anthropicAuth: AnthropicAuth | "" = sameAddress ? (existing?.anthropicAuth ?? "") : "";
  if (key || models.length === 0) {
    const { probe: checked } = await probeWithFallbacks(baseUrl, spend, anthropicUrl, options);
    if (checked.result === "rejected") throw new TacosError(checked.error || "The service rejected this API key");
    verified = checked.result === "ok";
    if (anthropicUrl) {
      const auth = await checkAnthropicAuth(anthropicUrl, spend, options);
      if (!auth.ok && auth.rejected) throw new TacosError("The Anthropic address rejected this API key");
      anthropic = true;
      anthropicAuth = auth.ok ? auth.auth : (sameAddress ? (existing?.anthropicAuth ?? "") : "");
      if (!auth.ok) verified = false;
    } else if (verified) {
      if (isAnthropicHost(baseUrl)) {
        anthropic = true;
        anthropicAuth = "api-key";
      } else {
        const detected = await detectBaseAnthropicAuth(baseUrl, spend, options);
        anthropic = Boolean(detected);
        anthropicAuth = detected ?? "";
      }
    }
    if (models.length === 0) models = checked.models;
  } else if (anthropicUrl) {
    anthropic = true;
  }
  if (models.length === 0) throw new TacosError("Could not read this API's models. Enter the model names.");
  models = models.slice(0, MAX_MODELS);
  if (models.some((model) => model.length > MAX_MODEL)) throw new TacosError("Model name is too long");
  return { label, baseUrl, key, models, verified, anthropic, anthropicUrl, anthropicAuth };
}

/**
 * Discovers models from an unsaved or edited API draft so the user can inspect and pick models
 * BEFORE saving, with clear error diagnostics when listing fails.
 */
export async function discoverEndpointModels(
  input: { baseUrl: string; key: string; anthropicUrl?: string },
  existing?: { baseUrl: string; apiKey: string; anthropic?: boolean; anthropicUrl?: string; anthropicAuth?: AnthropicAuth },
  options?: EndpointProbeOptions
): Promise<ModelDiscoveryResult> {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  await assertSafeEndpointUrl(baseUrl, options);
  const anthropicUrl = input.anthropicUrl?.trim() ? normalizeAnthropicUrl(input.anthropicUrl) : "";
  if (anthropicUrl) await assertSafeEndpointUrl(anthropicUrl, options);

  const local = isLocalAddress(baseUrl) && (!anthropicUrl || isLocalAddress(anthropicUrl));
  const sameAddress = Boolean(existing && existing.baseUrl === baseUrl && (existing.anthropicUrl ?? "") === anthropicUrl);
  let key = input.key.trim();
  if (!key) {
    if (sameAddress && existing?.apiKey) key = existing.apiKey;
    else if (local) key = LOCAL_KEY;
    else throw new TacosError("API key is required");
  }

  const { probe: checked, suggestedBaseUrl } = await probeWithFallbacks(baseUrl, key, anthropicUrl, options);
  if (checked.result === "rejected") {
    throw new TacosError(checked.error || "The service rejected this API key");
  }

  let anthropic = isAnthropicHost(baseUrl) || Boolean(anthropicUrl);
  let anthropicAuth: AnthropicAuth | "" = isAnthropicHost(baseUrl) ? "api-key" : "";
  if (anthropicUrl) {
    const auth = await checkAnthropicAuth(anthropicUrl, key, options);
    if (auth.ok) anthropicAuth = auth.auth;
  } else if (checked.result === "ok" && !isAnthropicHost(baseUrl)) {
    const detected = await detectBaseAnthropicAuth(suggestedBaseUrl ?? baseUrl, key, options);
    if (detected) {
      anthropic = true;
      anthropicAuth = detected;
    }
  }

  const models = checked.models.slice(0, MAX_MODELS * 2);
  if (checked.result !== "ok") {
    return {
      models: [],
      listed: false,
      anthropic,
      anthropicAuth,
      message: checked.error || "Could not read this API's models.",
    };
  }
  if (models.length === 0) {
    return {
      models: [],
      listed: true,
      anthropic,
      anthropicAuth,
      suggestedBaseUrl,
      message: "The service returned an empty model list. Add model names manually.",
    };
  }
  return {
    models,
    listed: true,
    anthropic,
    anthropicAuth,
    suggestedBaseUrl,
  };
}

/** Every model the service lists for this key, for choosing which ones harnesses see. */
export async function listServiceModels(
  api: Pick<OwnApi, "baseUrl" | "apiKey" | "anthropicUrl">,
  options?: EndpointProbeOptions
): Promise<string[]> {
  const { probe: checked } = await probeWithFallbacks(api.baseUrl, api.apiKey, api.anthropicUrl ?? "", options);
  if (checked.result === "rejected") throw new TacosError(checked.error || "The service rejected this API key");
  if (checked.result !== "ok") throw new TacosError(checked.error || "Could not read this API's models.");
  return [...new Set(checked.models)].slice(0, MAX_MODELS * 2);
}

function pickAnthropicTestModel(models: string[], fallback: string): string {
  const claude = models.find((m) => /claude/i.test(m));
  return claude ?? fallback;
}

/**
 * Tests one specific model with a real minimal inference request (1 token) on every protocol
 * this endpoint declares (OpenAI and/or Anthropic).
 */
export async function testEndpointModel(
  api: Pick<OwnApi, "baseUrl" | "apiKey" | "anthropicUrl" | "anthropic" | "anthropicAuth"> & { model: string },
  options?: EndpointProbeOptions
): Promise<ModelTestResult> {
  const model = api.model.trim();
  if (!model) throw new TacosError("Enter a model name to test");

  const baseUrl = normalizeBaseUrl(api.baseUrl);
  const anthropicUrl = api.anthropicUrl?.trim() ? normalizeAnthropicUrl(api.anthropicUrl) : "";
  const isAnthropicOnly = isAnthropicHost(baseUrl);

  let openai: ChannelTest | undefined;
  let anthropic: ChannelTest | undefined;

  if (!isAnthropicOnly) {
    openai = await probeOpenAiChat(baseUrl, api.apiKey, model, options);
  }

  if (isAnthropicOnly || anthropicUrl || api.anthropic) {
    const messagesUrl = anthropicUrl ? `${anthropicUrl}/v1/messages` : `${baseUrl}/messages`;
    const primaryAuth: AnthropicAuth = isAnthropicOnly
      ? "api-key"
      : api.anthropicAuth === "bearer"
        ? "bearer"
        : "api-key";
    anthropic = await probeAnthropicMessages(messagesUrl, api.apiKey, primaryAuth, model, options);
    if (!isAnthropicOnly && !anthropic.ok && (anthropic.status === 401 || anthropic.status === 403)) {
      const alt: AnthropicAuth = primaryAuth === "api-key" ? "bearer" : "api-key";
      const retry = await probeAnthropicMessages(messagesUrl, api.apiKey, alt, model, options);
      if (retry.ok) anthropic = retry;
    }
  }

  const ok = isAnthropicOnly
    ? Boolean(anthropic?.ok)
    : anthropicUrl || api.anthropic
      ? Boolean(openai?.ok || anthropic?.ok)
      : Boolean(openai?.ok);

  const ms = (openai?.ok ? openai.ms : null) ?? (anthropic?.ok ? anthropic.ms : null) ?? openai?.ms ?? anthropic?.ms ?? null;
  const message = ok
    ? ""
    : openai && !openai.ok
      ? openai.message
      : anthropic?.message || "Model test failed";

  return { model, ok, ms, message, openai, anthropic };
}

/**
 * End-to-end Test of an API: checks model listing AND executes a minimal real inference call
 * (`max_tokens: 1`) on OpenAI and/or Anthropic channels so dead keys, empty balances, broken
 * gateways, or unusable models never falsely pass.
 */
export async function testEndpoint(
  api: Pick<OwnApi, "baseUrl" | "apiKey" | "anthropicUrl" | "anthropic" | "anthropicAuth"> & {
    models?: string[];
    model?: string;
  },
  options?: EndpointProbeOptions
): Promise<EndpointTest> {
  const at = new Date().toISOString();
  const started = Date.now();
  const baseUrl = normalizeBaseUrl(api.baseUrl);
  const anthropicUrl = api.anthropicUrl?.trim() ? normalizeAnthropicUrl(api.anthropicUrl) : "";
  const isAnthropicOnly = isAnthropicHost(baseUrl);

  const { probe: listed } = await probeWithFallbacks(baseUrl, api.apiKey, anthropicUrl, options);
  const listMs = Date.now() - started;

  if (listed.result === "rejected") {
    return {
      at,
      ok: false,
      ms: listMs,
      modelsCount: null,
      message: listed.error || "The service rejected this API key",
    };
  }

  const modelsCount = listed.result === "ok" ? listed.models.length : null;
  const liveModels = listed.result === "ok" ? listed.models : [];
  const configuredModels = (api.models ?? []).map((m) => m.trim()).filter(Boolean);
  const staleModels = liveModels.length > 0 ? configuredModels.filter((m) => !liveModels.includes(m)) : [];
  const liveConfigured = liveModels.length > 0 ? configuredModels.filter((m) => liveModels.includes(m)) : configuredModels;
  const candidateModels =
    liveConfigured.length > 0
      ? liveConfigured
      : configuredModels.length > 0
        ? configuredModels
        : liveModels;
  const requestedModel = api.model?.trim() ?? "";
  const requestedIsUsable =
    Boolean(requestedModel) &&
    !isLikelyNonChatModel(requestedModel) &&
    (liveModels.length === 0 || liveModels.includes(requestedModel));
  const preferredModel = (requestedIsUsable ? requestedModel : "") || pickDefaultChatModel(candidateModels);

  if (!preferredModel) {
    return {
      at,
      ok: false,
      ms: listMs,
      modelsCount,
      message:
        listed.result === "ok"
          ? "The service returned 0 models. Add a model name before testing."
          : listed.error || "No answer from the OpenAI-format address",
    };
  }

  let openai: ChannelTest | undefined;
  let anthropic: ChannelTest | undefined;

  if (!isAnthropicOnly) {
    openai = await probeOpenAiChat(baseUrl, api.apiKey, preferredModel, options);
    if (!openai.ok && isModelUnavailableError(openai.status ?? 0, openai.message)) {
      const otherSaved = candidateModels.find((m) => m !== preferredModel && !isLikelyNonChatModel(m));
      if (otherSaved) {
        const retry = await probeOpenAiChat(baseUrl, api.apiKey, otherSaved, options);
        if (retry.ok) openai = retry;
      } else if (liveConfigured.length === 0 && configuredModels.length > 0 && liveModels.length > 0) {
        // All saved models disappeared from `/models`; probe one live model so we can distinguish
        // a dead account/gateway from merely stale saved model names.
        const liveFallback = pickDefaultChatModel(liveModels);
        if (liveFallback && liveFallback !== preferredModel) {
          const fallbackProbe = await probeOpenAiChat(baseUrl, api.apiKey, liveFallback, options);
          if (fallbackProbe.ok) {
            openai = {
              ...openai,
              message: `Saved model "${preferredModel}" is no longer available on this API (live model "${liveFallback}" works — edit this API to update its models)`,
            };
          } else if (
            isAuthError(fallbackProbe.status ?? 0, fallbackProbe.message) ||
            isQuotaError(fallbackProbe.status ?? 0, fallbackProbe.message)
          ) {
            openai = fallbackProbe;
          }
        }
      }
    }
  }

  if (isAnthropicOnly || anthropicUrl || api.anthropic) {
    const anthModel = pickAnthropicTestModel(candidateModels, preferredModel);
    const messagesUrl = anthropicUrl ? `${anthropicUrl}/v1/messages` : `${baseUrl}/messages`;
    const primaryAuth: AnthropicAuth = isAnthropicOnly
      ? "api-key"
      : api.anthropicAuth === "bearer"
        ? "bearer"
        : "api-key";
    anthropic = await probeAnthropicMessages(messagesUrl, api.apiKey, primaryAuth, anthModel, options);
    if (!isAnthropicOnly && !anthropic.ok && (anthropic.status === 401 || anthropic.status === 403)) {
      const alt: AnthropicAuth = primaryAuth === "api-key" ? "bearer" : "api-key";
      const retry = await probeAnthropicMessages(messagesUrl, api.apiKey, alt, anthModel, options);
      if (retry.ok) anthropic = retry;
    }
  }

  const ok = isAnthropicOnly
    ? Boolean(anthropic?.ok)
    : anthropicUrl
      ? Boolean(openai?.ok && anthropic?.ok)
      : Boolean(openai?.ok);

  const ms = (openai?.ms ?? anthropic?.ms ?? listMs) ?? null;

  let message = "";
  if (!ok) {
    if (openai && !openai.ok) {
      message = openai.message;
    } else if (anthropic && !anthropic.ok) {
      message = anthropic.message;
    } else {
      message = listed.error || "No answer from the OpenAI-format address";
    }
  }

  return {
    at,
    ok,
    ms,
    message,
    modelsCount,
    modelTested: isAnthropicOnly ? anthropic?.model : openai?.model ?? preferredModel,
    ...(staleModels.length > 0 ? { staleModels } : {}),
    openai,
    anthropic,
  };
}

export function parseEndpointTest(raw: string | null | undefined): EndpointTest | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as EndpointTest;
    return typeof value.at === "string" && typeof value.ok === "boolean" ? value : null;
  } catch {
    return null;
  }
}

/** One person's APIs in the form one harness reads them. Null when it has none it can use. */
export function keysForHarness(apis: OwnApi[], harness: HarnessId): HarnessKeys | null {
  // agy signs in with Google only and ACP does not consume TaCos model keys.
  if (harness === "agy" || harness === "acp") return null;
  const keys: HarnessKeys = { env: {}, endpoints: [] };
  for (const api of apis) {
    // Claude Code runs only on an API in Anthropic's format; the key goes to that API's own address.
    if (harness === "claude" && !speaksAnthropic(api)) continue;
    // The id holds only hex after its prefix, so this is always a legal variable name.
    const envVar = `TACOS_MODEL_KEY_${api.id.replace(/^endpoint-/, "").toUpperCase()}`;
    keys.env[envVar] = api.apiKey;
    // Claude Code gets the API's Anthropic address and the way that address takes the key.
    const forClaude = harness === "claude";
    keys.endpoints.push({
      id: api.id,
      label: api.label,
      baseUrl: forClaude ? claudeAddress(api) : api.baseUrl,
      envVar,
      models: api.models,
      anthropic: speaksAnthropic(api),
      ...(forClaude && api.anthropicAuth === "bearer" ? { bearer: true } : {}),
    });
  }
  return Object.keys(keys.env).length > 0 ? keys : null;
}
