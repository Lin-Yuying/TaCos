/** Rules for one model API, shared by the database store and a member computer's own file. */
import type { HarnessId, HarnessKeys } from "./harness/types";
import { TacosError } from "./tacos-error";

const MAX_KEY = 4_000;
const MAX_MODEL = 120;
const MAX_LABEL = 60;
export const MAX_ENDPOINTS = 20;
const MAX_MODELS = 200;
const VERIFY_TIMEOUT_MS = 10_000;
// Anthropic's own API always speaks its Messages format and takes the key in x-api-key.
export const ANTHROPIC_HOST = "api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";

/**
 * `anthropic`: the API speaks Anthropic's Messages format (its own address, or a gateway that
 * answers /messages the Anthropic way). Only such an API can run Claude Code.
 */
export type OwnApi = { id: string; label: string; baseUrl: string; apiKey: string; models: string[]; anthropic?: boolean };

function isAnthropicHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === ANTHROPIC_HOST;
  } catch {
    return false;
  }
}

/** Whether Claude Code can run on this API. */
export function speaksAnthropic(api: { baseUrl: string; anthropic?: boolean }): boolean {
  return Boolean(api.anthropic) || isAnthropicHost(api.baseUrl);
}

/** The address Claude Code calls: the API's own, without the /v1 it adds itself. */
export function anthropicBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/v1\/?$/, "");
}

// "unknown" means the service gave no usable answer, which says nothing about the key: this server
// may need a proxy, or the service may have no model list.
type Probe = { result: "ok" | "rejected" | "unknown"; models: string[] };

async function probeWith(baseUrl: string, headers: Record<string, string>): Promise<Probe> {
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      // A redirect must not carry the key to an address nobody typed.
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403) return { result: "rejected", models: [] };
    const text = await response.text();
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
async function answersMessages(baseUrl: string, key: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/messages`, {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      redirect: "error",
    });
    if (response.status !== 400) return false;
    const body = (await response.json()) as { type?: unknown; error?: { type?: unknown } };
    return body.type === "error" && body.error?.type === "invalid_request_error";
  } catch {
    return false;
  }
}

// Anthropic's own API takes the key in x-api-key. Elsewhere Bearer comes first; a service that
// turns it down gets one more try the Anthropic way before the key counts as rejected.
async function probe(baseUrl: string, key: string): Promise<Probe> {
  const anthropicHeaders = { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION };
  if (isAnthropicHost(baseUrl)) return probeWith(baseUrl, anthropicHeaders);
  const bearer = await probeWith(baseUrl, { Authorization: `Bearer ${key}` });
  return bearer.result === "rejected" ? probeWith(baseUrl, anthropicHeaders) : bearer;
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
 * Checks a new or changed API. A blank key keeps the stored one, and blank models are read from
 * the API itself. Refuses a key the service turned down.
 */
export async function checkEndpointInput(
  input: { label: string; baseUrl: string; key: string; models: string },
  existing?: { baseUrl: string; apiKey: string; anthropic?: boolean }
): Promise<{ label: string; baseUrl: string; key: string; models: string[]; verified: boolean; anthropic: boolean }> {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const label = input.label.trim() || new URL(baseUrl).hostname;
  if (label.length > MAX_LABEL) throw new TacosError("Name is too long");
  const key = input.key.trim();
  if (key.length > MAX_KEY) throw new TacosError("API key is too long");
  let models = [...new Set(input.models.split(/[\s,]+/).filter(Boolean))];
  // The stored key must not follow a changed address to a server it was never meant for.
  if (!key && (!existing || existing.baseUrl !== baseUrl)) throw new TacosError("API key is required");

  let verified = false;
  // Kept from before when nothing is asked of the service; the same address keeps its format.
  let anthropic = isAnthropicHost(baseUrl) || Boolean(existing?.anthropic && existing.baseUrl === baseUrl);
  if (key || models.length === 0) {
    const checked = await probe(baseUrl, key || existing?.apiKey || "");
    if (checked.result === "rejected") throw new TacosError("The service rejected this API key");
    verified = checked.result === "ok";
    if (verified) anthropic = isAnthropicHost(baseUrl) || (await answersMessages(baseUrl, key || existing?.apiKey || ""));
    if (models.length === 0) models = checked.models;
  }
  if (models.length === 0) throw new TacosError("Could not read this API's models. Enter the model names.");
  models = models.slice(0, MAX_MODELS);
  if (models.some((model) => model.length > MAX_MODEL)) throw new TacosError("Model name is too long");
  return { label, baseUrl, key, models, verified, anthropic };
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
    keys.endpoints.push({ id: api.id, label: api.label, baseUrl: api.baseUrl, envVar, models: api.models, anthropic: speaksAnthropic(api) });
  }
  return Object.keys(keys.env).length > 0 ? keys : null;
}
