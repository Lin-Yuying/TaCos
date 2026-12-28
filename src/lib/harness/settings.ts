import { isServerMode } from "../server-mode";
import { clearHarnessDetectCache, getCustomHarnessBins, warmHarnessDetectCache } from "./detect-bin";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import { HARNESS_META } from "./meta";
import { clearHarnessModelCache } from "./models";
import type { PersonalHarnessPrefs } from "./prefs";
import { FIRST_CLASS_HARNESS_IDS, listHarnessDetect } from "./registry";
import type { DetectResult, HarnessGate, HarnessId, HarnessSettingsView, HarnessStatus } from "./types";
export type { HarnessSettingsView } from "./types";
import { harnessGate, readyWithKeys } from "./gate";

function filterKeyed(keyed: HarnessId[], prefs?: PersonalHarnessPrefs): HarnessId[] {
  return keyed.filter((id) => HARNESS_META[id]?.authType === "api_only" || prefs?.[id]?.allowApi !== false);
}

export async function getHarnessSettingsView(
  workspaceId: string,
  keyed: HarnessId[] = [],
  detects: DetectResult[] = listHarnessDetect(),
  prefs?: PersonalHarnessPrefs
): Promise<HarnessSettingsView> {
  const label = (id: HarnessId) => HARNESS_LABEL[id] ?? HARNESS_META[id]?.label ?? id;
  const customBins = isServerMode() ? {} : getCustomHarnessBins();
  const effectiveKeyed = filterKeyed(keyed, prefs);
  // A computer that did not report a harness (an older runner, say) shows it as not installed.
  const reported = new Map(detects.map((detect) => [detect.id, detect]));
  const known: DetectResult[] = FIRST_CLASS_HARNESS_IDS.map((id) => reported.get(id) ?? {
    id, label: label(id), installed: false, binary: null, version: null, ready: false, error: "missing_binary", hint: null,
  });
  const rows: HarnessStatus[] = known.map((detect) => {
    const meta = HARNESS_META[detect.id];
    const allowApi = meta.authType === "dual" ? (prefs?.[detect.id]?.allowApi ?? true) : meta.authType === "api_only";
    const subSignedIn = meta.authType !== "api_only" && detect.installed && detect.ready;
    return {
      ...readyWithKeys(detect, effectiveKeyed),
      enabled: prefs?.[detect.id]?.enabled ?? true,
      allowApi,
      customBinary: customBins[detect.id] ?? null,
      subSignedIn,
    };
  });
  return { rows, gate: getPersonalHarnessGate(keyed, known, prefs) };
}

/** Clear detect caches and rebuild the settings view (hot refresh after install). */
export async function refreshHarnessSettingsView(
  workspaceId: string,
  keyed: HarnessId[] = [],
  detects?: DetectResult[],
  prefs?: PersonalHarnessPrefs
): Promise<HarnessSettingsView> {
  clearHarnessDetectCache();
  clearHarnessModelCache();
  await warmHarnessDetectCache();
  return getHarnessSettingsView(workspaceId, keyed, detects, prefs);
}

/**
 * The gate for a member's own Agent (My agent and their chats): every harness enabled and ready
 * on their computer, spending their own subscription or API.
 */
export function getPersonalHarnessGate(
  keyed: HarnessId[] = [],
  detects?: DetectResult[],
  prefs?: PersonalHarnessPrefs
): HarnessGate {
  const enabledById: Partial<Record<HarnessId, boolean>> = {};
  if (prefs) {
    for (const [id, pref] of Object.entries(prefs) as Array<[HarnessId, { enabled: boolean; allowApi: boolean }]>) {
      if (pref) enabledById[id] = pref.enabled;
    }
  }
  return harnessGate(enabledById, filterKeyed(keyed, prefs), detects);
}


