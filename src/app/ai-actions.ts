"use server";

import { revalidatePath } from "next/cache";

import { requireAdmin, requireSiteAdmin, requireWorkspace } from "@/lib/auth";
import { draftTask, generateTasks, getAiSettingsView, saveAgentRuntime } from "@/lib/ai";
import {
  getModelKeysView,
  harnessViewFor,
  removeModelEndpoint,
  saveEditModel,
  saveModelEndpoint,
} from "@/lib/model-keys";
import { getProject, TacosError } from "@/lib/issues";
import type { AiSettingsView, AiTaskDraft, ModelDiscoveryView, ModelKeysView, ModelTestView } from "@/lib/ai-constants";
import type { ActionResult } from "./actions";

async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof TacosError) {
      return {
        ok: false,
        error: err.hint ? `${err.message} — ${err.hint}` : err.message,
      };
    }
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

export async function saveAgentRuntimeAction(
  workspaceId: string,
  input: { proxy?: string }
): Promise<ActionResult<AiSettingsView>> {
  return run(async () => {
    await requireAdmin(workspaceId);
    return saveAgentRuntime(workspaceId, input);
  });
}

// A key only ever belongs to whoever is signed in: no action takes a user id from the browser.
async function refreshModelViews(workspaceId: string, userId: string): Promise<ModelKeysView> {
  revalidatePath(`/${workspaceId}`, "layout");
  return getModelKeysView(userId);
}

export async function saveModelEndpointAction(
  workspaceId: string,
  input: { id?: string; label: string; baseUrl: string; key: string; models: string; anthropicUrl?: string }
): Promise<ActionResult<{ view: ModelKeysView; verified: boolean }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const { proxy } = await getAiSettingsView(workspaceId);
    const { verified } = await saveModelEndpoint(user.id, input, { proxy });
    return { view: await refreshModelViews(workspaceId, user.id), verified };
  });
}

export async function testModelEndpointAction(workspaceId: string, id: string): Promise<ActionResult<ModelKeysView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const { proxy } = await getAiSettingsView(workspaceId);
    const { testModelEndpoint } = await import("@/lib/model-keys");
    await testModelEndpoint(user.id, id, { proxy });
    return refreshModelViews(workspaceId, user.id);
  });
}

export async function listModelEndpointModelsAction(workspaceId: string, id: string): Promise<ActionResult<string[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const { proxy } = await getAiSettingsView(workspaceId);
    const { listModelEndpointModels } = await import("@/lib/model-keys");
    return listModelEndpointModels(user.id, id, { proxy });
  });
}

export async function discoverModelEndpointModelsAction(
  workspaceId: string,
  input: { id?: string; baseUrl: string; key: string; anthropicUrl?: string }
): Promise<ActionResult<ModelDiscoveryView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const { proxy } = await getAiSettingsView(workspaceId);
    const { discoverModelEndpointModels } = await import("@/lib/model-keys");
    return discoverModelEndpointModels(user.id, input, { proxy });
  });
}

export async function testModelEndpointModelAction(
  workspaceId: string,
  input: { id?: string; baseUrl: string; key: string; anthropicUrl?: string; model: string }
): Promise<ActionResult<ModelTestView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const { proxy } = await getAiSettingsView(workspaceId);
    const { testModelEndpointModel } = await import("@/lib/model-keys");
    return testModelEndpointModel(user.id, input, { proxy });
  });
}

export async function findModelImportsAction(workspaceId: string): Promise<ActionResult<import("@/lib/model-import").ImportCandidate[]>> {
  return run(async () => {
    await requireWorkspace(workspaceId);
    await requireSiteAdmin();
    const { findModelImports } = await import("@/lib/model-keys");
    return findModelImports();
  });
}

export async function importModelEndpointsAction(
  workspaceId: string,
  refs: string[]
): Promise<ActionResult<{ view: ModelKeysView; failed: { ref: string; error: string }[] }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await requireSiteAdmin();
    const { proxy } = await getAiSettingsView(workspaceId);
    const { importModelEndpoints } = await import("@/lib/model-keys");
    const failed = await importModelEndpoints(user.id, refs, { proxy });
    return { view: await refreshModelViews(workspaceId, user.id), failed };
  });
}

export async function removeModelEndpointAction(
  workspaceId: string,
  id: string
): Promise<ActionResult<ModelKeysView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await removeModelEndpoint(user.id, id);
    return refreshModelViews(workspaceId, user.id);
  });
}

export async function saveEditModelAction(
  workspaceId: string,
  id: string,
  model: string
): Promise<ActionResult<ModelKeysView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await saveEditModel(user.id, id, model);
    return refreshModelViews(workspaceId, user.id);
  });
}

async function projectLabel(workspaceId: string, viewerId: string, projectId?: string): Promise<string | undefined> {
  if (!projectId) return undefined;
  const project = await getProject(workspaceId, projectId, viewerId);
  return project ? `${project.name} (${project.key})` : undefined;
}

export async function generateTasksAction(
  workspaceId: string,
  input: { prompt: string; projectId?: string; context?: string }
): Promise<ActionResult<AiTaskDraft[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return generateTasks({
      workspaceId,
      userId: user.id,
      prompt: input.prompt,
      context: input.context,
      project: await projectLabel(workspaceId, user.id, input.projectId),
    });
  });
}

export async function draftIssueAction(
  workspaceId: string,
  input: { prompt: string; projectId?: string }
): Promise<ActionResult<AiTaskDraft>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return draftTask({
      workspaceId,
      userId: user.id,
      prompt: input.prompt,
      project: await projectLabel(workspaceId, user.id, input.projectId),
    });
  });
}

export async function runHarnessInstallAction(
  workspaceId: string,
  id: string,
  mode: "install" | "upgrade"
): Promise<
  ActionResult<{
    ok: boolean;
    message: string;
    version: string | null;
    rows: import("@/lib/harness/types").HarnessStatus[];
    gate: import("@/lib/harness/types").HarnessGate;
  }>
> {
  return run(async () => {
    const { isServerMode } = await import("@/lib/server-mode");
    // On a server each member's harnesses are on their own computer, so any member may
    // install or upgrade their own; on this computer's own server it stays an admin action.
    const { user } = isServerMode() ? await requireWorkspace(workspaceId) : await requireAdmin(workspaceId);
    const {
      FIRST_CLASS_HARNESS_IDS,
      getPersonalHarnessPrefs,
      runHarnessInstall,
      runHarnessUpgrade,
      refreshHarnessSettingsView,
    } = await import("@/lib/harness");
    if (!(FIRST_CLASS_HARNESS_IDS as readonly string[]).includes(id)) {
      throw new Error("Unknown harness");
    }
    const harnessId = id as import("@/lib/harness").HarnessId;
    const result = isServerMode()
      ? await (await import("@/lib/runner/hub")).runHarnessRecipeOnRunner(workspaceId, user.id, harnessId, mode)
      : mode === "upgrade" ? await runHarnessUpgrade(harnessId) : await runHarnessInstall(harnessId);
    const prefs = await getPersonalHarnessPrefs(user.id);
    const view = await refreshHarnessSettingsView(workspaceId, ...(await harnessViewFor(user.id)), prefs);
    revalidatePath(`/${workspaceId}/settings`, "page");
    revalidatePath(`/${workspaceId}/agent`, "page");
    return {
      ok: result.ok,
      message: result.message,
      version: result.version ?? null,
      // On a server the rows come from this computer's last report, which predates the
      // recipe; the version the recipe just read is the current one.
      rows: result.version ? view.rows.map((row) => (row.id === harnessId ? { ...row, version: result.version ?? row.version } : row)) : view.rows,
      gate: view.gate,
    };
  });
}

export async function checkHarnessUpdatesAction(
  workspaceId: string,
  force = false
): Promise<
  ActionResult<{
    rows: import("@/lib/harness/types").HarnessStatus[];
  }>
> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const {
      getHarnessSettingsView,
      getPersonalHarnessPrefs,
      checkAllHarnessUpdates,
    } = await import("@/lib/harness");
    const prefs = await getPersonalHarnessPrefs(user.id);
    const view = await getHarnessSettingsView(workspaceId, ...(await harnessViewFor(user.id)), prefs);
    const currentById = Object.fromEntries(view.rows.map((row) => [row.id, row.version])) as Record<
      string,
      string | null
    >;
    // On a server the harnesses live on the member's computer, so that computer asks npm.
    const { isServerMode } = await import("@/lib/server-mode");
    const updates = isServerMode()
      ? (await (await import("@/lib/runner/hub")).checkHarnessUpdatesOnRunner(workspaceId, user.id, force)) ?? []
      : await checkAllHarnessUpdates(currentById, force);
    const byId = new Map(updates.map((item) => [item.id, item]));
    const rows = view.rows.map((row) => {
      const info = byId.get(row.id);
      return {
        ...row,
        latestVersion: info?.latest ?? null,
        updateAvailable: info?.updateAvailable ?? false,
        updateCheckFailed: Boolean(info?.error),
      };
    });
    return { rows };
  });
}

export type HarnessAcpStatusView = {
  detect: import("@/lib/harness/types").DetectResult | null;
  enabled: boolean;
  customBinary: string | null;
  envSet: boolean;
};

export type HarnessRunnerStatusView = {
  online: boolean;
  lastSeenAt: string | null;
  platform: string | null;
};

export type HarnessProbeResult = {
  ok: boolean;
  binaryOk: boolean;
  authOk: boolean;
  modelCount: number;
  ms: number;
  error: string | null;
};

export type HarnessLoginLaunchResult = {
  launched: boolean;
  url: string | null;
  code: string | null;
  command: string;
  authFile: string | null;
  loginKind: "browser" | "terminal";
  vendor: string;
};

async function buildAcpStatusView(
  userId: string,
  prefs: import("@/lib/harness").PersonalHarnessPrefs
): Promise<HarnessAcpStatusView> {
  const { isServerMode } = await import("@/lib/server-mode");
  const { getCustomHarnessBins, getHarnessAdapter } = await import("@/lib/harness");
  const serverMode = isServerMode();
  if (serverMode) {
    const { runnerViewFor } = await import("@/lib/runner/hub");
    const runnerView = await runnerViewFor(userId);
    return {
      detect: runnerView.capabilities?.harnesses.find((entry) => entry.id === "acp") ?? null,
      enabled: prefs.acp?.enabled ?? true,
      customBinary: null,
      envSet: false,
    };
  }
  return {
    detect: getHarnessAdapter("acp")?.detect() ?? null,
    enabled: prefs.acp?.enabled ?? true,
    customBinary: getCustomHarnessBins().acp ?? null,
    envSet: Boolean((process.env.TACOS_ACP_BIN ?? "").trim()),
  };
}

export async function refreshHarnessDetectAction(
  workspaceId: string
): Promise<
  ActionResult<{
    rows: import("@/lib/harness/types").HarnessStatus[];
    gate: import("@/lib/harness/types").HarnessGate;
    runner: HarnessRunnerStatusView | null;
    acp: HarnessAcpStatusView;
  }>
> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const { isServerMode } = await import("@/lib/server-mode");
    const { getPersonalHarnessPrefs, refreshHarnessSettingsView } = await import("@/lib/harness");
    const prefs = await getPersonalHarnessPrefs(user.id);
    const view = await refreshHarnessSettingsView(workspaceId, ...(await harnessViewFor(user.id)), prefs);
    const serverMode = isServerMode();
    let runner: HarnessRunnerStatusView | null = null;
    if (serverMode) {
      const { runnerViewFor } = await import("@/lib/runner/hub");
      const rv = await runnerViewFor(user.id);
      runner = {
        online: rv.online,
        lastSeenAt: rv.lastSeenAt,
        platform: rv.capabilities?.platform ?? null,
      };
    }
    const acp = await buildAcpStatusView(user.id, prefs);
    return { rows: view.rows, gate: view.gate, runner, acp };
  });
}

export async function savePersonalHarnessPrefAction(
  workspaceId: string,
  id: string,
  patch: { enabled?: boolean; allowApi?: boolean; customBinary?: string | null }
): Promise<
  ActionResult<{
    rows: import("@/lib/harness/types").HarnessStatus[];
    gate: import("@/lib/harness/types").HarnessGate;
    acp: HarnessAcpStatusView;
  }>
> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const {
      clearHarnessModelCache,
      KNOWN_HARNESS_IDS,
      getPersonalHarnessPrefs,
      refreshHarnessSettingsView,
      savePersonalHarnessPref,
      setCustomHarnessBin,
    } = await import("@/lib/harness");
    const { isServerMode } = await import("@/lib/server-mode");

    if (!(KNOWN_HARNESS_IDS as readonly string[]).includes(id)) {
      throw new TacosError("Unknown harness", 400);
    }
    const harnessId = id as import("@/lib/harness").HarnessId;

    if (patch.customBinary !== undefined) {
      if (isServerMode()) {
        throw new TacosError("Custom binary paths stay on each member's computer", 400);
      }
      await requireSiteAdmin();
      try {
        setCustomHarnessBin(harnessId, patch.customBinary);
      } catch (err) {
        throw new TacosError(err instanceof Error ? err.message : "Invalid binary path", 400);
      }
    }

    let prefs = await getPersonalHarnessPrefs(user.id);
    if (patch.enabled !== undefined || patch.allowApi !== undefined) {
      prefs = await savePersonalHarnessPref(user.id, harnessId, {
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.allowApi !== undefined ? { allowApi: patch.allowApi } : {}),
      });
    }

    clearHarnessModelCache();
    const view = await refreshHarnessSettingsView(workspaceId, ...(await harnessViewFor(user.id)), prefs);
    const acp = await buildAcpStatusView(user.id, prefs);
    revalidatePath(`/${workspaceId}/settings`, "page");
    revalidatePath(`/${workspaceId}/agent`, "page");
    return { rows: view.rows, gate: view.gate, acp };
  });
}

export async function probeHarnessAction(
  workspaceId: string,
  id: string
): Promise<ActionResult<HarnessProbeResult>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const {
      clearHarnessDetectCache,
      clearHarnessModelCache,
      getHarnessAdapter,
      getPersonalHarnessPrefs,
      KNOWN_HARNESS_IDS,
      listComposerModels,
    } = await import("@/lib/harness");
    const { readyWithKeys } = await import("@/lib/harness/gate");
    const { modelAccessFor } = await import("@/lib/model-keys");
    const { isServerMode } = await import("@/lib/server-mode");

    if (!(KNOWN_HARNESS_IDS as readonly string[]).includes(id)) {
      throw new TacosError("Unknown harness", 400);
    }
    const harnessId = id as import("@/lib/harness").HarnessId;
    const started = Date.now();

    if (isServerMode()) {
      const { runnerViewFor } = await import("@/lib/runner/hub");
      const rv = await runnerViewFor(user.id);
      if (!rv.online || !rv.capabilities) {
        return { ok: false, binaryOk: false, authOk: false, modelCount: 0, ms: Date.now() - started, error: "Desktop runner is offline." };
      }
      const detect = rv.capabilities.harnesses.find((row) => row.id === harnessId);
      if (!detect || !detect.installed) {
        return { ok: false, binaryOk: false, authOk: false, modelCount: 0, ms: Date.now() - started, error: detect?.hint ?? "Not installed" };
      }
      const prefs = await getPersonalHarnessPrefs(user.id);
      const keyed = (rv.capabilities.keyed ?? []).filter((entry) => entry === "pi" || entry === "claude" || prefs[entry]?.allowApi !== false);
      const status = readyWithKeys(detect, keyed);
      const modelCount = rv.capabilities.models?.[harnessId]?.length ?? 0;
      return {
        ok: status.ready,
        binaryOk: true,
        authOk: status.ready,
        modelCount,
        ms: Date.now() - started,
        error: status.ready ? null : (status.hint || status.error || "Not set up"),
      };
    }

    clearHarnessDetectCache();
    clearHarnessModelCache();
    const adapter = getHarnessAdapter(harnessId);
    if (!adapter) {
      return { ok: false, binaryOk: false, authOk: false, modelCount: 0, ms: Date.now() - started, error: "Harness is not available" };
    }
    const detect = adapter.detect();
    const prefs = await getPersonalHarnessPrefs(user.id);
    const keyed = (await harnessViewFor(user.id))[0];
    const effectiveKeyed = keyed.filter((entry) => entry === "pi" || entry === "claude" || prefs[entry]?.allowApi !== false);
    const status = readyWithKeys(detect, effectiveKeyed);
    let modelCount = 0;
    if (status.ready && harnessId !== "acp") {
      try {
        const models = await listComposerModels([harnessId], await modelAccessFor(user.id, harnessId));
        modelCount = models[harnessId]?.length ?? 0;
      } catch {
        modelCount = 0;
      }
    }
    return {
      ok: status.ready,
      binaryOk: status.installed,
      authOk: status.ready,
      modelCount,
      ms: Date.now() - started,
      error: status.ready ? null : (status.hint || status.error || "Not set up"),
    };
  });
}

export async function startHarnessLoginAction(
  workspaceId: string,
  id: string
): Promise<ActionResult<HarnessLoginLaunchResult>> {
  return run(async () => {
    const { user, role } = await requireWorkspace(workspaceId);
    const { findHarnessBinary, HARNESS_META, KNOWN_HARNESS_IDS } = await import("@/lib/harness");
    const { isServerMode } = await import("@/lib/server-mode");

    if (!(KNOWN_HARNESS_IDS as readonly string[]).includes(id)) {
      throw new TacosError("Unknown harness", 400);
    }
    const harnessId = id as import("@/lib/harness").HarnessId;
    const meta = HARNESS_META[harnessId];
    if (!meta?.loginCommand || !meta.loginArgs || !meta.loginKind) {
      throw new TacosError("This harness does not support account sign-in", 400);
    }

    const base: HarnessLoginLaunchResult = {
      launched: false,
      url: null,
      code: null,
      command: meta.loginCommand,
      authFile: meta.authFile,
      loginKind: meta.loginKind,
      vendor: meta.ownAccount ?? meta.label,
    };

    const canLaunch = !isServerMode() && meta.loginKind === "browser" && (role === "admin" || user.siteRole === "admin");
    if (!canLaunch) return base;

    const binary = findHarnessBinary(harnessId);
    if (!binary) return base;

    const { spawn } = await import("node:child_process");
    const { getAiSettingsView } = await import("@/lib/ai");
    const ai = await getAiSettingsView(workspaceId);
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (ai.proxy) {
      for (const k of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) {
        env[k] = ai.proxy;
      }
    }

    const child = spawn(binary, meta.loginArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
      env,
    });
    let output = "";
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        child.stdout?.removeAllListeners("data");
        child.stderr?.removeAllListeners("data");
        child.removeAllListeners("error");
        child.removeAllListeners("exit");
        resolve();
      };
      const onData = (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if (output.length > 4096) output = output.slice(-4096);
        if (/https?:\/\/\S+/.test(output) && /\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/.test(output)) {
          done();
        }
      };
      const timer = setTimeout(done, 2_200);
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", done);
      child.once("exit", done);
    });
    child.unref();

    const urlMatch = output.match(/https?:\/\/[^\s"'<>]+/);
    const codeMatch = output.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/);
    return {
      ...base,
      launched: true,
      url: urlMatch ? urlMatch[0] : null,
      code: codeMatch ? codeMatch[0] : null,
    };
  });
}

export async function getRunnerConcurrencyAction(workspaceId: string): Promise<ActionResult<{ slots: number; serverMode: boolean }>> {
  return run(async () => {
    await requireWorkspace(workspaceId);
    const { isServerMode } = await import("@/lib/server-mode");
    if (isServerMode()) return { slots: 4, serverMode: true };
    const { getRunnerConcurrency } = await import("@/runner/keys");
    return { slots: getRunnerConcurrency(), serverMode: false };
  });
}

export async function saveRunnerConcurrencyAction(workspaceId: string, slots: number): Promise<ActionResult<{ slots: number }>> {
  return run(async () => {
    const ctx = await requireWorkspace(workspaceId);
    const { isServerMode } = await import("@/lib/server-mode");
    if (isServerMode()) {
      throw new TacosError("Concurrent run slots are configured on each member's local computer", 400);
    }
    if (ctx.role !== "admin") {
      throw new TacosError("Only workspace admins can change concurrent run slots", 403);
    }
    const { setRunnerConcurrency } = await import("@/runner/keys");
    return { slots: setRunnerConcurrency(slots) };
  });
}
