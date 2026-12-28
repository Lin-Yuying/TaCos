/**
 * Per-user harness preferences (enable/disable and allow Model API for dual-mode engines).
 * Scoped strictly to one user — never blocks shared agents or other members.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { userHarnessPrefs } from "@/db/schema";
import { KNOWN_HARNESS_IDS } from "./meta";
import type { HarnessId } from "./types";

export type PersonalHarnessPref = {
  enabled: boolean;
  allowApi: boolean;
};

export type PersonalHarnessPrefs = Partial<Record<HarnessId, PersonalHarnessPref>>;

function isKnownHarnessId(id: string): id is HarnessId {
  return (KNOWN_HARNESS_IDS as readonly string[]).includes(id);
}

export async function getPersonalHarnessPrefs(userId: string): Promise<PersonalHarnessPrefs> {
  const rows = await getDb()
    .select()
    .from(userHarnessPrefs)
    .where(eq(userHarnessPrefs.userId, userId));
  const out: PersonalHarnessPrefs = {};
  for (const row of rows) {
    if (!isKnownHarnessId(row.harnessId)) continue;
    out[row.harnessId] = {
      enabled: row.enabled !== 0,
      allowApi: row.allowApi !== 0,
    };
  }
  return out;
}

export async function savePersonalHarnessPref(
  userId: string,
  harnessId: HarnessId,
  patch: Partial<PersonalHarnessPref>
): Promise<PersonalHarnessPrefs> {
  if (!isKnownHarnessId(harnessId)) {
    throw new Error(`Unknown harness id: ${harnessId}`);
  }
  const current = (await getPersonalHarnessPrefs(userId))[harnessId] ?? { enabled: true, allowApi: true };
  const next: PersonalHarnessPref = {
    enabled: patch.enabled ?? current.enabled,
    allowApi: patch.allowApi ?? current.allowApi,
  };
  const updatedAt = new Date().toISOString();
  await getDb()
    .insert(userHarnessPrefs)
    .values({
      userId,
      harnessId,
      enabled: next.enabled ? 1 : 0,
      allowApi: next.allowApi ? 1 : 0,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: [userHarnessPrefs.userId, userHarnessPrefs.harnessId],
      set: {
        enabled: next.enabled ? 1 : 0,
        allowApi: next.allowApi ? 1 : 0,
        updatedAt,
      },
    });
  return getPersonalHarnessPrefs(userId);
}
