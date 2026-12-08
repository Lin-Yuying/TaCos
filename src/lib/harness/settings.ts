import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { aiSettings } from "@/db/schema";
import { clearHarnessDetectCache,warmHarnessDetectCache } from "./detect-bin";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import { FIRST_CLASS_HARNESS_IDS, listHarnessDetect } from "./registry";
import type { DetectResult, HarnessGate, HarnessId, HarnessSettingsView, HarnessStatus } from "./types";
export type { HarnessSettingsView } from "./types";
import { harnessGate, readyWithKeys } from "./gate";

export async function getHarnessSettingsView(
  workspaceId: string,
  keyed: HarnessId[] = [],
  detects: DetectResult[] = listHarnessDetect()
): Promise<HarnessSettingsView> {
  const label = (id: HarnessId) => HARNESS_LABEL[id] ?? id;
  // A computer that did not report a harness (an older runner, say) shows it as not installed.
  const reported = new Map(detects.map((detect) => [detect.id, detect]));
  const known: DetectResult[] = FIRST_CLASS_HARNESS_IDS.map((id) => reported.get(id) ?? {
    id, label: label(id), installed: false, binary: null, version: null, ready: false, error: "missing_binary", hint: null,
  });
  const rows: HarnessStatus[] = known.map((detect) => ({
    ...readyWithKeys(detect, keyed),
    enabled: true,
  }));
  return { rows, gate: getPersonalHarnessGate(keyed, known) };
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
 * The gate for a member's own Agent (My agent and their chats): every harness ready on their
 * computer, spending their own subscription or API.
 */
export function getPersonalHarnessGate(keyed: HarnessId[] = [], detects?: DetectResult[]): HarnessGate {
  return harnessGate({}, keyed, detects);
}


