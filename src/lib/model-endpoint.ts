/** Rules for one model API, shared by the database store and a member computer's own file. */
import dns from "node:dns/promises";
import net from "node:net";
import type { HarnessId, HarnessKeys } from "./harness/types";
import { isServerMode } from "./server-mode";
import { TacosError } from "./tacos-error";

const MAX_KEY = 4_000;
const MAX_MODEL = 120;
const MAX_LABEL = 60;
export const MAX_ENDPOINTS = 20;
const MAX_MODELS = 200;
const VERIFY_TIMEOUT_MS = 10_000;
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

/** The last Test of an API, kept with it so the row can show it. */
export type EndpointTest = { at: string; ok: boolean; ms: number | null; message: string };

/** The key a model server on this computer gets when it asks for none (Ollama, LM Studio). */
export const LOCAL_KEY = "local";

function isAnthropicHost(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return parsed.protocol === "https:" && parsed.hostname === ANTHROPIC_HOST;
  } catch {
    return false;
  }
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
    const host = new URL(baseUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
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

// "unknown" means the service gave no usable answer, which says nothing about the key: this server
// may need a proxy, or the service may have no model list.
type Probe = { result: "ok" | "rejected" | "unknown"; models: string[] };

async function probeWith(baseUrl: string, headers: Record<string, string>, options?: { allowLoopback?: boolean }): Promise<Probe> {
  try {
    await assertSafeEndpointUrl(baseUrl, options);
    const response = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      // A redirect must not carry the key to an address nobody typed.
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403) return { result: "rejected", models: [] };
    const text = await readBoundedText(response);
    if (response.status === 400 && text.includes("API_KEY_INVALID")) return { result: "rejected", models: [] };
    if (!response.ok) return { result: "unknown", models: [] };
    const data = (JSON.parse(text) as { data?: { id?: unknown }[] }).data ?? [];
    const models = data.map((entry) => entry.id).filter((id): id is string => typeof id === "string");
    return { result: "ok", models };
  } catch {
    return { result: "unknown", models: [] };
  }
}

/**
 * Whether the service runs Anthropic's Messages API for this key. An empty request names no model,
 * so nothing is generated or billed: an Anthropic-format service refuses it as an
 * invalid_request_error. A model list cannot tell: some gateways list models in both shapes and
 * still refuse /messages.
 */
async function answersMessagesWith(url: string, headers: Record<string, string>, options?: { allowLoopback?: boolean }): Promise<"yes" | "no" | "rejected"> {
  try {
    await assertSafeEndpointUrl(url, options);
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403) return "rejected";
    if (response.status !== 400) return "no";
    const body = JSON.parse(await readBoundedText(response, 128 * 1024)) as { type?: unknown; error?: { type?: unknown } };
    return body.type === "error" && body.error?.type === "invalid_request_error" ? "yes" : "no";
  } catch {
    return "no";
  }
}

async function answersMessages(baseUrl: string, key: string, options?: { allowLoopback?: boolean }): Promise<boolean> {
  return (await answersMessagesWith(`${baseUrl}/messages`, { "x-api-key": key }, options)) === "yes";
}

/**
 * How a separate Anthropic address takes this key: x-api-key first, then Bearer (OpenRouter and
 * local servers document ANTHROPIC_AUTH_TOKEN). Null when the service refused it both ways.
 * An address the person typed is trusted to speak the format unless the key is refused.
 */
async function anthropicAuthFor(anthropicUrl: string, key: string, options?: { allowLoopback?: boolean }): Promise<AnthropicAuth | null> {
  const url = `${anthropicUrl}/v1/messages`;
  const apiKey = await answersMessagesWith(url, { "x-api-key": key }, options);
  if (apiKey === "yes") return "api-key";
  const bearer = await answersMessagesWith(url, { Authorization: `Bearer ${key}` }, options);
  if (bearer === "yes") return "bearer";
  if (apiKey === "rejected" && bearer === "rejected") return null;
  return bearer === "rejected" ? "api-key" : "bearer";
}

// Anthropic's own API takes the key in x-api-key. Elsewhere Bearer comes first; a service that
// turns it down gets one more try the Anthropic way before the key counts as rejected.
async function probe(baseUrl: string, key: string, options?: { allowLoopback?: boolean }): Promise<Probe> {
  const anthropicHeaders = { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION };
  if (isAnthropicHost(baseUrl)) return probeWith(baseUrl, anthropicHeaders, options);
  const bearer = await probeWith(baseUrl, { Authorization: `Bearer ${key}` }, options);
  return bearer.result === "rejected" ? probeWith(baseUrl, anthropicHeaders, options) : bearer;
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
  options?: { allowLoopback?: boolean }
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
    const checked = await probe(baseUrl, spend, options);
    if (checked.result === "rejected") throw new TacosError("The service rejected this API key");
    verified = checked.result === "ok";
    if (anthropicUrl) {
      const auth = await anthropicAuthFor(anthropicUrl, spend, options);
      if (!auth) throw new TacosError("The Anthropic address rejected this API key");
      anthropic = true;
      anthropicAuth = auth;
    } else if (verified) {
      anthropic = isAnthropicHost(baseUrl) || (await answersMessages(baseUrl, spend, options));
      anthropicAuth = anthropic ? "api-key" : "";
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

/** Every model the service lists for this key, for choosing which ones harnesses see. */
export async function listServiceModels(
  api: Pick<OwnApi, "baseUrl" | "apiKey">,
  options?: { allowLoopback?: boolean }
): Promise<string[]> {
  const checked = await probe(api.baseUrl, api.apiKey, options);
  if (checked.result === "rejected") throw new TacosError("The service rejected this API key");
  if (checked.result !== "ok") throw new TacosError("Could not read this API's models.");
  return [...new Set(checked.models)].slice(0, MAX_MODELS * 2);
}

/** Test: asks for the model list (and the Anthropic address, if any) and times the answer. */
export async function testEndpoint(
  api: Pick<OwnApi, "baseUrl" | "apiKey" | "anthropicUrl">,
  options?: { allowLoopback?: boolean }
): Promise<EndpointTest> {
  const at = new Date().toISOString();
  const started = Date.now();
  const checked = await probe(api.baseUrl, api.apiKey, options);
  const ms = Date.now() - started;
  if (checked.result === "rejected") return { at, ok: false, ms, message: "The service rejected this API key" };
  if (checked.result !== "ok") return { at, ok: false, ms: null, message: "No answer from the OpenAI-format address" };
  if (api.anthropicUrl && !(await anthropicAuthFor(api.anthropicUrl, api.apiKey))) {
    return { at, ok: false, ms, message: "The Anthropic address rejected this API key" };
  }
  return { at, ok: true, ms, message: "" };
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
  // agy signs in with Google only and has no way to take another API.
  if (harness === "agy") return null;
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
