import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { aiSettings } from "@/db/schema";
import { clearHarnessDetectCache,warmHarnessDetectCache } from "./detect-bin";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import { FIRST_CLASS_HARNESS_IDS, listHarnessDetect } from "./registry";
import type { DetectResult, HarnessGate, HarnessId, HarnessSettingsView, HarnessStatus } from "./types";
export type { HarnessSettingsView } from "./types";
import { harnessGate, readyWithKeys } from "./gate";

function parseEnabledMap(raw: string | null | undefined): Partial<Record<HarnessId, boolean>> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Partial<Record<HarnessId, boolean>> = {};
    for (const id of FIRST_CLASS_HARNESS_IDS) {
      const value = (parsed as Record<string, unknown>)[id];
      if (typeof value === "boolean") out[id] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export async function loadHarnessEnabledMap(
  workspaceId: string
): Promise<Partial<Record<HarnessId, boolean>>> {
  const db = getDb();
  const [row] = await db
    .select({ harnessEnabled: aiSettings.harnessEnabled })
    .from(aiSettings)
    .where(eq(aiSettings.workspaceId, workspaceId))
    .limit(1);
  return parseEnabledMap(row?.harnessEnabled);
}

export async function getHarnessSettingsView(
  workspaceId: string,
  keyed: HarnessId[] = [],
  detects: DetectResult[] = listHarnessDetect()
): Promise<HarnessSettingsView> {
  const enabledById = await loadHarnessEnabledMap(workspaceId);
  const label = (id: HarnessId) => HARNESS_LABEL[id] ?? id;
  // A computer that did not report a harness (an older runner, say) shows it as not installed.
  const reported = new Map(detects.map((detect) => [detect.id, detect]));
  const known: DetectResult[] = FIRST_CLASS_HARNESS_IDS.map((id) => reported.get(id) ?? {
    id, label: label(id), installed: false, binary: null, version: null, ready: false, error: "missing_binary", hint: null,
  });
  const rows: HarnessStatus[] = known.map((detect) => ({
    ...readyWithKeys(detect, keyed),
    enabled: enabledById[detect.id] ?? true,
  }));
  const rules = FIRST_CLASS_HARNESS_IDS.map((id) => ({ id, label: label(id), enabled: enabledById[id] ?? true }));
  return { rows, rules, gate: getPersonalHarnessGate(keyed, known) };
}

export async function setHarnessEnabled(
  workspaceId: string,
  id: HarnessId,
  enabled: boolean
): Promise<HarnessSettingsView> {
  if (!FIRST_CLASS_HARNESS_IDS.includes(id)) {
    throw new Error(`Unknown harness id: ${id}`);
  }
  const db = getDb();
  const now = new Date().toISOString();
  const current = await loadHarnessEnabledMap(workspaceId);
  const next = { ...current, [id]: enabled };
  const payload = JSON.stringify(next);

  const [row] = await db
    .select({ workspaceId: aiSettings.workspaceId })
    .from(aiSettings)
    .where(eq(aiSettings.workspaceId, workspaceId))
    .limit(1);

  if (row) {
    await db
      .update(aiSettings)
      .set({ harnessEnabled: payload, updatedAt: now })
      .where(eq(aiSettings.workspaceId, workspaceId));
  } else {
    // Create a minimal AI settings row so harness prefs persist.
    await db.insert(aiSettings).values({
      workspaceId,
      baseUrl: "",
      model: "",
      apiKey: "",
      enabled: 1,
      updatedAt: now,
      engine: "api",
      proxy: "",
      harnessEnabled: payload,
    });
  }
  return getHarnessSettingsView(workspaceId);
}

/** Clear detect caches and rebuild the settings view (hot refresh after install). */
export async function refreshHarnessSettingsView(
  workspaceId: string,
  keyed: HarnessId[] = [],
  detects?: DetectResult[]
): Promise<HarnessSettingsView> {
  clearHarnessDetectCache();
  await warmHarnessDetectCache();
  return getHarnessSettingsView(workspaceId, keyed, detects);
}

/**
 * The gate for a member's own Agent (My agent and their chats). Workspace switches do not apply:
 * they decide what shared agents and automations may run, and a member spends their own
 * subscription or API on their own computer.
 */
export function getPersonalHarnessGate(keyed: HarnessId[] = [], detects?: DetectResult[]): HarnessGate {
  return harnessGate({}, keyed, detects);
}

/** True when a workspace admin turned this harness off for shared agents and automations. */
export async function harnessOffInWorkspace(workspaceId: string, engine: string): Promise<boolean> {
  const enabledById = await loadHarnessEnabledMap(workspaceId);
  return enabledById[engine as HarnessId] === false;
}

export const HARNESS_OFF_HINT = "A workspace admin turned this harness off for shared agents and automations in Settings → Harness.";

