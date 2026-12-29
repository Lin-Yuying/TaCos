/**
 * A member's own model APIs: an address and a key, whichever service that is. Each one belongs
 * to one person. It reaches a harness as an environment variable on that person's own turn and
 * pays for that person's inline edits. Nobody else's turn sees it.
 */
import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { userModelKeys } from "@/db/schema";
import type { ModelKeysView } from "./ai-constants";
import { decryptKey, encryptKey } from "./ai-secret";
import { signedInHarnesses } from "./harness/gate";
import { HARNESS_META } from "./harness/meta";
import { getPersonalHarnessPrefs } from "./harness/prefs";
import {
  checkEndpointInput,
  discoverEndpointModels,
  keysForHarness,
  LOCAL_KEY,
  listServiceModels,
  MAX_ENDPOINTS,
  parseEndpointTest,
  pickDefaultChatModel,
  speaksAnthropic,
  speaksOpenAi,
  testEndpoint,
  testEndpointModel,
  type AnthropicAuth,
  type ModelDiscoveryResult,
  type ModelTestResult,
  type OwnApi,
} from "./model-endpoint";
import { findImportCandidates, readImportCandidate, type ImportCandidate } from "./model-import";
import type { ModelAccess } from "./harness/models";
import { FIRST_CLASS_HARNESS_IDS } from "./harness/registry";
import type { DetectResult, HarnessId, HarnessKeys } from "./harness/types";
import { TacosError } from "./issues";
import { runnerViewFor } from "./runner/hub";
import { isServerMode } from "./server-mode";

type KeyRow = typeof userModelKeys.$inferSelect;

function modelList(row: Pick<KeyRow, "models">): string[] {
  return row.models.split("\n").filter(Boolean);
}

async function readRows(userId: string): Promise<KeyRow[]> {
  return getDb().select().from(userModelKeys).where(eq(userModelKeys.userId, userId));
}

export async function getModelKeysView(userId: string): Promise<ModelKeysView> {
  const view: ModelKeysView = { endpoints: [], editProvider: null, editModel: "" };
  for (const row of await readRows(userId)) {
    const key = decryptKey(row.apiKey);
    if (!key) continue;
    view.endpoints.push({
      id: row.provider,
      label: row.label,
      baseUrl: row.baseUrl,
      models: modelList(row),
      anthropic: speaksAnthropic({ baseUrl: row.baseUrl, anthropic: row.anthropic === 1 }),
      anthropicUrl: row.anthropicUrl,
      local: key === LOCAL_KEY,
      lastTest: parseEndpointTest(row.lastTest),
      keyHint: key === LOCAL_KEY ? "" : `••••${key.slice(-4)}`,
    });
    if (row.forEdits === 1) {
      view.editProvider = row.provider;
      view.editModel = row.editModel;
    }
  }
  return view;
}

function refuseOnServer(): void {
  if (isServerMode()) {
    throw new TacosError("Model APIs stay on each member's computer", 400, "Open TaCos on your own computer to change them.");
  }
}

/**
 * Adds an API, or changes one when `id` is set. A blank key keeps the stored one, and blank models
 * are read from the API itself. Refuses a key the service turned down.
 */
export async function saveModelEndpoint(
  userId: string,
  input: { id?: string; label: string; baseUrl: string; key: string; models: string; anthropicUrl?: string },
  options?: { proxy?: string }
): Promise<{ verified: boolean }> {
  refuseOnServer();
  const rows = await readRows(userId);
  const existing = input.id ? rows.find((row) => row.provider === input.id) : undefined;
  if (input.id && !existing) throw new TacosError("This API no longer exists", 400);
  if (!existing && rows.length >= MAX_ENDPOINTS) throw new TacosError("Too many APIs");
  const { label, baseUrl, key, models, verified, anthropic, anthropicUrl, anthropicAuth } = await checkEndpointInput(
    input,
    existing && {
      baseUrl: existing.baseUrl,
      apiKey: decryptKey(existing.apiKey) ?? "",
      anthropic: existing.anthropic === 1,
      anthropicUrl: existing.anthropicUrl,
      anthropicAuth: (existing.anthropicAuth || undefined) as AnthropicAuth | undefined,
    },
    options
  );

  const updatedAt = new Date().toISOString();
  const joined = models.join("\n");
  const defaultModel = pickDefaultChatModel(models);
  if (existing) {
    await getDb()
      .update(userModelKeys)
      .set({
        label,
        baseUrl,
        models: joined,
        anthropic: anthropic ? 1 : 0,
        anthropicUrl,
        anthropicAuth,
        updatedAt,
        // A model taken off the list must not stay behind as the inline-edit choice.
        editModel: models.includes(existing.editModel) ? existing.editModel : defaultModel,
        ...(key ? { apiKey: encryptKey(key) } : {}),
      })
      .where(and(eq(userModelKeys.userId, userId), eq(userModelKeys.provider, existing.provider)));
  } else {
    await getDb()
      .insert(userModelKeys)
      .values({
        userId,
        provider: `endpoint-${crypto.randomBytes(6).toString("hex")}`,
        apiKey: encryptKey(key),
        editModel: defaultModel,
        // The first API starts doing inline edits; a later one waits to be picked.
        forEdits: rows.some((row) => row.forEdits === 1) ? 0 : 1,
        label,
        baseUrl,
        models: joined,
        anthropic: anthropic ? 1 : 0,
        anthropicUrl,
        anthropicAuth,
        updatedAt,
      });
  }
  return { verified };
}

export async function removeModelEndpoint(userId: string, id: string): Promise<void> {
  await getDb()
    .delete(userModelKeys)
    .where(and(eq(userModelKeys.userId, userId), eq(userModelKeys.provider, id)));
  const rows = await readRows(userId);
  if (rows.length === 0 || rows.some((row) => row.forEdits === 1)) return;
  await getDb()
    .update(userModelKeys)
    .set({ forEdits: 1 })
    .where(and(eq(userModelKeys.userId, userId), eq(userModelKeys.provider, rows[0].provider)));
}

export async function saveEditModel(userId: string, id: string, model: string): Promise<void> {
  refuseOnServer();
  const rows = await readRows(userId);
  const row = rows.find((entry) => entry.provider === id);
  if (!row || !modelList(row).includes(model)) throw new TacosError("This API no longer exists", 400);
  const db = getDb();
  await db.update(userModelKeys).set({ forEdits: 0 }).where(eq(userModelKeys.userId, userId));
  await db
    .update(userModelKeys)
    .set({ forEdits: 1, editModel: model })
    .where(and(eq(userModelKeys.userId, userId), eq(userModelKeys.provider, id)));
}

async function ownRow(userId: string, id: string): Promise<{ row: KeyRow; apiKey: string }> {
  const row = (await readRows(userId)).find((entry) => entry.provider === id);
  const apiKey = row && decryptKey(row.apiKey);
  if (!row || !apiKey) throw new TacosError("This API no longer exists", 400);
  return { row, apiKey };
}

/** Test: runs a real minimal inference probe on the saved API and keeps the detailed result. */
export async function testModelEndpoint(userId: string, id: string, options?: { proxy?: string }): Promise<void> {
  refuseOnServer();
  const { row, apiKey } = await ownRow(userId, id);
  const result = await testEndpoint(
    {
      baseUrl: row.baseUrl,
      apiKey,
      anthropic: row.anthropic === 1,
      anthropicUrl: row.anthropicUrl || undefined,
      anthropicAuth: (row.anthropicAuth || undefined) as AnthropicAuth | undefined,
      models: modelList(row),
      model: row.editModel || undefined,
    },
    options
  );
  await getDb()
    .update(userModelKeys)
    .set({ lastTest: JSON.stringify(result) })
    .where(and(eq(userModelKeys.userId, userId), eq(userModelKeys.provider, id)));
}

/** Every model the service lists, for choosing which ones harnesses see. */
export async function listModelEndpointModels(userId: string, id: string, options?: { proxy?: string }): Promise<string[]> {
  refuseOnServer();
  const { row, apiKey } = await ownRow(userId, id);
  return listServiceModels({ baseUrl: row.baseUrl, apiKey, anthropicUrl: row.anthropicUrl || undefined }, options);
}

/** Fetches models from an unsaved or edited API form draft (reuses stored key if id is set and key is blank). */
export async function discoverModelEndpointModels(
  userId: string,
  input: { id?: string; baseUrl: string; key: string; anthropicUrl?: string },
  options?: { proxy?: string }
): Promise<ModelDiscoveryResult> {
  refuseOnServer();
  const rows = input.id ? await readRows(userId) : [];
  const existing = input.id ? rows.find((row) => row.provider === input.id) : undefined;
  return discoverEndpointModels(
    input,
    existing && {
      baseUrl: existing.baseUrl,
      apiKey: decryptKey(existing.apiKey) ?? "",
      anthropic: existing.anthropic === 1,
      anthropicUrl: existing.anthropicUrl,
      anthropicAuth: (existing.anthropicAuth || undefined) as AnthropicAuth | undefined,
    },
    options
  );
}

/** Tests one specific model on a saved or draft API with a minimal real inference call. */
export async function testModelEndpointModel(
  userId: string,
  input: { id?: string; baseUrl: string; key: string; anthropicUrl?: string; model: string },
  options?: { proxy?: string }
): Promise<ModelTestResult> {
  refuseOnServer();
  const rows = input.id ? await readRows(userId) : [];
  const existing = input.id ? rows.find((row) => row.provider === input.id) : undefined;
  const trimmedKey = input.key.trim();
  const sameAddress = Boolean(
    existing &&
      existing.baseUrl === input.baseUrl.trim().replace(/\/chat\/completions\/?$/, "").replace(/\/+$/, "") &&
      (existing.anthropicUrl ?? "") === (input.anthropicUrl?.trim().replace(/\/v1\/messages$/, "").replace(/\/messages$/, "").replace(/\/v1$/, "").replace(/\/+$/, "") ?? "")
  );
  const apiKey = trimmedKey || (sameAddress ? (decryptKey(existing!.apiKey) ?? "") : "") || (input.baseUrl.includes("localhost") || input.baseUrl.includes("127.0.0.1") || input.baseUrl.includes("[::1]") ? LOCAL_KEY : "");
  if (!apiKey) throw new TacosError("API key is required");
  return testEndpointModel(
    {
      baseUrl: input.baseUrl,
      apiKey,
      anthropic: sameAddress ? existing?.anthropic === 1 : Boolean(input.anthropicUrl?.trim()),
      anthropicUrl: input.anthropicUrl?.trim() || undefined,
      anthropicAuth: sameAddress ? ((existing?.anthropicAuth || undefined) as AnthropicAuth | undefined) : undefined,
      model: input.model,
    },
    options
  );
}

/** APIs in Claude Code's and Codex's config files on this computer (this server is that computer). */
export function findModelImports(): ImportCandidate[] {
  refuseOnServer();
  return findImportCandidates();
}

/** Adds the picked candidates, each checked like a typed one. Failures are reported per ref. */
export async function importModelEndpoints(
  userId: string,
  refs: string[],
  options?: { proxy?: string }
): Promise<{ ref: string; error: string }[]> {
  refuseOnServer();
  const failed: { ref: string; error: string }[] = [];
  for (const ref of refs) {
    const candidate = readImportCandidate(ref);
    if (!candidate?.key) {
      failed.push({ ref, error: "No key was found for this API." });
      continue;
    }
    try {
      await saveModelEndpoint(
        userId,
        { label: candidate.label, baseUrl: candidate.baseUrl, key: candidate.key, models: candidate.model, anthropicUrl: candidate.anthropicUrl },
        options
      );
    } catch (error) {
      failed.push({ ref, error: error instanceof Error ? error.message : "Could not add this API" });
    }
  }
  return failed;
}

/** What this person's inline edits and task drafts call, or null when they have nothing set up. */
export async function resolveEditConfig(
  userId: string
): Promise<{ baseUrl: string; model: string; apiKey: string } | null> {
  const row = (await readRows(userId)).find((entry) => entry.forEdits === 1);
  const apiKey = row && decryptKey(row.apiKey);
  if (!row || !apiKey || !row.editModel) return null;
  return { baseUrl: row.baseUrl, model: row.editModel, apiKey };
}

async function readApis(userId: string): Promise<OwnApi[]> {
  const apis: OwnApi[] = [];
  for (const row of await readRows(userId)) {
    const apiKey = decryptKey(row.apiKey);
    if (apiKey) {
      apis.push({
        id: row.provider,
        label: row.label,
        baseUrl: row.baseUrl,
        apiKey,
        models: modelList(row),
        anthropic: row.anthropic === 1,
        anthropicUrl: row.anthropicUrl || undefined,
        anthropicAuth: (row.anthropicAuth || undefined) as AnthropicAuth | undefined,
      });
    }
  }
  return apis;
}

/** This person's APIs in the form one harness reads them. Null when it has none it can use. */
export async function harnessKeysFor(userId: string, harness: HarnessId): Promise<HarnessKeys | null> {
  if (HARNESS_META[harness]?.authType === "dual") {
    const prefs = await getPersonalHarnessPrefs(userId);
    if (prefs[harness]?.allowApi === false) return null;
  }
  return keysForHarness(await readApis(userId), harness);
}

/** Harnesses this person can run on their own APIs, whatever this machine is signed in to. */
export async function harnessesWithKeys(userId: string): Promise<HarnessId[]> {
  const prefs = await getPersonalHarnessPrefs(userId);
  const allowed = (id: HarnessId) => HARNESS_META[id]?.authType !== "dual" || prefs[id]?.allowApi !== false;
  if (isServerMode()) return ((await runnerViewFor(userId)).capabilities?.keyed ?? []).filter(allowed);
  const apis = await readApis(userId);
  return FIRST_CLASS_HARNESS_IDS.filter((id) => {
    if (!allowed(id)) return false;
    const usableApis = id === "claude" ? apis : apis.filter((api) => speaksOpenAi(api));
    return Boolean(keysForHarness(usableApis, id));
  });
}

/**
 * The harness settings arguments for one viewer. On a server the harnesses are the ones their own
 * computer last reported.
 */
export async function harnessViewFor(userId: string): Promise<[HarnessId[], DetectResult[] | undefined]> {
  if (!isServerMode()) return [await harnessesWithKeys(userId), undefined];
  const [{ capabilities }, prefs] = await Promise.all([runnerViewFor(userId), getPersonalHarnessPrefs(userId)]);
  // A runner older or newer than this server may report harnesses this server does not know.
  const known = (id: string): id is HarnessId => (FIRST_CLASS_HARNESS_IDS as readonly string[]).includes(id);
  const allowed = (id: HarnessId) => HARNESS_META[id]?.authType !== "dual" || prefs[id]?.allowApi !== false;
  return [
    (capabilities?.keyed ?? []).filter(known).filter(allowed),
    capabilities?.harnesses.filter((detect) => known(detect.id)),
  ];
}

export async function modelAccessFor(userId: string, harness?: HarnessId): Promise<ModelAccess> {
  if (harness && HARNESS_META[harness]?.authType === "dual") {
    const prefs = await getPersonalHarnessPrefs(userId);
    if (prefs[harness]?.allowApi === false) return { endpoints: [], signedIn: signedInHarnesses() };
  }
  const keys = await harnessKeysFor(userId, "pi");
  return { endpoints: keys?.endpoints ?? [], signedIn: signedInHarnesses() };
}
