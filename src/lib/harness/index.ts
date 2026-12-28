export type {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRequest,
  DetectResult,
  HarnessAdapter,
  HarnessGate,
  HarnessId,
  HarnessSettingsView,
  HarnessStatus,
  InstallResult,
  McpStdioConfig,
  ModelOption,
  SubscriptionInfo,
  SubscriptionWindow,
  TurnEvent,
  TurnInput,
  TurnUsage,
} from "./types";

export {
  clearHarnessDetectCache,
  findHarnessBinary,
  getCustomHarnessBins,
  HARNESS_BIN_ENV,
  HARNESS_CANDIDATES,
  HARNESS_SHELL_NAMES,
  HARNESS_VERSION_ARGS,
  readHarnessVersion,
  setCustomHarnessBin,
} from "./detect-bin";

export { HARNESS_META, KNOWN_HARNESS_IDS } from "./meta";
export type { HarnessAuthType, HarnessInstallMode, HarnessLoginKind, HarnessMeta } from "./meta";
export { getPersonalHarnessPrefs, savePersonalHarnessPref } from "./prefs";
export type { PersonalHarnessPref, PersonalHarnessPrefs } from "./prefs";

export {
  FIRST_CLASS_HARNESS_IDS,
  getHarnessAdapter,
  listHarnessAdapters,
  listHarnessDetect,
  requireHarnessAdapter,
} from "./registry";

export { harnessGate } from "./gate";

export { turnEventsToSse } from "./sse";

export {
  getHarnessSettingsView,
  getPersonalHarnessGate,
  refreshHarnessSettingsView,
} from "./settings";

export { runHarnessInstall, runHarnessUpgrade } from "./registry";
export { installHarnessRecipe, upgradeHarnessRecipe } from "./install-recipes";

export { clearHarnessModelCache, listComposerModels, listHarnessModels, resolveTurnModel } from "./models";

export { checkAllHarnessUpdates, checkHarnessUpdate, isNewerVersion } from "./update-check";
