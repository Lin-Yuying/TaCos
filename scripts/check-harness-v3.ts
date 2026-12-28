/**
 * Verification for the V3 Settings -> Harness redesign:
 * - HARNESS_META single source of truth completeness
 * - user_harness_prefs persistence (enable/disable + allowApi gating)
 * - setCustomHarnessBin validation & precedence (env > custom > PATH)
 * - Static UI invariants (Re-detect, Setup guide, proxy inside Harness panel,
 *   subscription fetching gated by supportsSubscription, copyable error output)
 * Run: npx tsx scripts/check-harness-v3.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-harness-v3-"));
process.env.TACOS_DATA_DIR = temp;
process.env.TACOS_SEED_DEMO = "0";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { users, userModelKeys } = await import("../src/db/schema");
  const { encryptKey } = await import("../src/lib/ai-secret");
  const harness = await import("../src/lib/harness");
  const modelKeys = await import("../src/lib/model-keys");
  const db = getDb();
  const now = new Date().toISOString();

  // 1. HARNESS_META covers every known harness id without node:* imports.
  const metaSrc = fs.readFileSync(path.join(process.cwd(), "src/lib/harness/meta.ts"), "utf8");
  assert(!/from\s+["']node:/.test(metaSrc), "meta.ts must be pure TS (client-safe)");
  for (const id of harness.KNOWN_HARNESS_IDS) {
    assert(harness.HARNESS_META[id]?.id === id, `missing HARNESS_META entry for ${id}`);
  }
  assert(harness.HARNESS_META.agy.installMode === "manual", "agy must be manual install");
  assert(harness.HARNESS_META.codex.supportsSubscription === true, "codex supports subscription");
  assert(harness.HARNESS_META.pi.supportsSubscription === false, "pi does not support subscription");
  assert(harness.HARNESS_META.claude.authType === "api_only", "claude is api_only");
  assert(harness.HARNESS_META.codex.authType === "dual", "codex is dual-mode");
  console.log("ok   HARNESS_META complete and client-safe");

  // 2. user_harness_prefs persistence: personal toggle & allowApi gating.
  await db.insert(users).values({ id: "u-v3", username: "v3", displayName: "V3", passwordHash: "x", createdAt: now } as never);
  await db.insert(userModelKeys).values({
    userId: "u-v3",
    provider: "endpoint-test1",
    apiKey: encryptKey("sk-v3-secret-1234"),
    editModel: "gpt-test",
    forEdits: 1,
    label: "Test API",
    baseUrl: "https://api.example.invalid/v1",
    models: "gpt-test",
    anthropic: 0,
    anthropicUrl: "",
    anthropicAuth: "",
    updatedAt: now,
  } as never);

  let keyed = await modelKeys.harnessesWithKeys("u-v3");
  assert(keyed.includes("codex") && keyed.includes("pi"), `expected codex & pi keyed (${keyed})`);

  let prefs = await harness.savePersonalHarnessPref("u-v3", "codex", { allowApi: false });
  assert(prefs.codex?.allowApi === false && prefs.codex?.enabled === true, "codex allowApi saved as false");
  keyed = await modelKeys.harnessesWithKeys("u-v3");
  assert(!keyed.includes("codex"), "codex must drop from harnessesWithKeys when allowApi=false");
  assert(keyed.includes("pi"), "pi must remain keyed");
  assert((await modelKeys.harnessKeysFor("u-v3", "codex")) === null, "harnessKeysFor(codex) must return null when allowApi=false");
  assert((await modelKeys.modelAccessFor("u-v3", "codex")).endpoints.length === 0, "modelAccessFor(codex) hides API endpoints when allowApi=false");
  assert((await modelKeys.modelAccessFor("u-v3", "pi")).endpoints.length === 1, "modelAccessFor(pi) still exposes API endpoints");

  prefs = await harness.savePersonalHarnessPref("u-v3", "codex", { enabled: false });
  const detects = harness.FIRST_CLASS_HARNESS_IDS.map((id) => ({
    id,
    label: harness.HARNESS_META[id].label,
    installed: true,
    binary: `/bin/${id}`,
    version: "1.0.0",
    ready: true,
    error: null,
    hint: null,
  }));
  const gate = harness.getPersonalHarnessGate(keyed, detects, prefs);
  assert(!gate.enabledReady.some((r) => r.id === "codex"), "disabled codex excluded from personal gate");
  assert(gate.agentAllowed === true, "other enabled ready harnesses still keep Agent allowed");

  const allOffPrefs = Object.fromEntries(
    harness.FIRST_CLASS_HARNESS_IDS.map((id) => [id, { enabled: false, allowApi: true }])
  ) as Record<import("../src/lib/harness").HarnessId, { enabled: boolean; allowApi: boolean }>;
  assert(harness.getPersonalHarnessGate(keyed, detects, allOffPrefs).agentAllowed === false, "all personal switches off closes gate");
  console.log("ok   user_harness_prefs gating works for enabled and allowApi");

  // 3. Custom binary override validation & precedence (env > custom > PATH).
  const fakeBin = path.join(temp, "fake-codex");
  fs.writeFileSync(fakeBin, "#!/bin/sh\necho 'codex-cli 9.9.9'\n", { mode: 0o755 });
  const nonExec = path.join(temp, "not-exec");
  fs.writeFileSync(nonExec, "nope", { mode: 0o644 });

  let rejectedRel = false;
  try { harness.setCustomHarnessBin("codex", "relative/codex"); } catch { rejectedRel = true; }
  assert(rejectedRel, "must reject relative binary path");

  let rejectedNonExec = false;
  try { harness.setCustomHarnessBin("codex", nonExec); } catch { rejectedNonExec = true; }
  assert(rejectedNonExec, "must reject non-executable binary path");

  delete process.env.TACOS_CODEX_BIN;
  harness.setCustomHarnessBin("codex", fakeBin);
  assert(harness.findHarnessBinary("codex") === fakeBin, "custom binary path must take precedence over PATH");

  const envBin = path.join(temp, "env-codex");
  fs.writeFileSync(envBin, "#!/bin/sh\necho 'codex-cli 8.8.8'\n", { mode: 0o755 });
  process.env.TACOS_CODEX_BIN = envBin;
  harness.clearHarnessDetectCache();
  assert(harness.findHarnessBinary("codex") === envBin, "TACOS_CODEX_BIN env must take precedence over custom path");

  delete process.env.TACOS_CODEX_BIN;
  harness.setCustomHarnessBin("codex", null);
  assert(!harness.getCustomHarnessBins().codex, "null clears custom binary path");
  console.log("ok   custom binary override validation and precedence");

  // 4. Static UI invariants for V3 redesign.
  const view = fs.readFileSync(path.join(process.cwd(), "src/components/settings-view.tsx"), "utf8");
  const agentStart = view.indexOf('<SettingsPanel id="agent"');
  const modelStart = view.indexOf('<SettingsPanel id="model-api"');
  const accessStart = view.indexOf('<SettingsPanel id="access"');
  const agentPanel = view.slice(agentStart, modelStart);
  const accessPanel = view.slice(accessStart);
  assert(agentPanel.includes('t("Re-detect")'), "Harness panel must include Re-detect");
  assert(agentPanel.includes('t("Setup guide")'), "Harness panel must include Setup guide for manual harnesses");
  assert(agentPanel.includes('id="settings-proxy"'), "Proxy must live inside Harness panel");
  assert(!accessPanel.includes('id="settings-proxy"'), "Proxy must not be duplicated in REST & MCP panel");
  assert(agentPanel.includes("enabled={row.installed && meta.supportsSubscription}"), "HarnessSubscription must only fetch when installed & supported");
  assert(agentPanel.includes("<CopyButton text={harnessErrorDetail}"), "error detail must be copyable, not buried in title tooltip");
  console.log("ok   UI invariants verified");

  fs.rmSync(temp, { recursive: true, force: true });
  console.log("check-harness-v3: pass");
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
