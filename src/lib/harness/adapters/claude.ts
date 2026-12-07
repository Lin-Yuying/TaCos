import { findHarnessBinary, readHarnessVersion } from "../detect-bin";
import { installHarnessRecipe, upgradeHarnessRecipe } from "../install-recipes";
import { listHarnessModels } from "../models";
import { loggedTurn } from "../turn-log";
import type { DetectResult, HarnessAdapter, ModelOption, TurnInput } from "../types";
import { openClaudeTurn } from "./claude-turn";

const LABEL = "Claude Code";
const INSTALL_HINT = "Install Claude Code, then add an API in Anthropic's format in Settings → Model API. TaCos does not use a Claude subscription.";

export const claudeAdapter: HarnessAdapter = {
  id: "claude",
  label: LABEL,
  detect(): DetectResult {
    const binary = findHarnessBinary("claude");
    if (!binary) {
      return { id: "claude", label: LABEL, installed: false, binary: null, version: null, ready: false, error: "missing_binary", hint: INSTALL_HINT };
    }
    const version = readHarnessVersion("claude", binary);
    if (!version) {
      return { id: "claude", label: LABEL, installed: true, binary, version: null, ready: false, error: "version_unreadable", hint: INSTALL_HINT };
    }
    // Ready only with the viewer's Anthropic-format API (gate.ts): a login on this machine never counts.
    return { id: "claude", label: LABEL, installed: true, binary, version, ready: true, error: null, hint: null };
  },
  listModels(): Promise<ModelOption[]> {
    return listHarnessModels("claude");
  },
  openTurn(input: TurnInput) {
    return loggedTurn("claude", input, (log) => openClaudeTurn(input, log));
  },
  install() {
    return installHarnessRecipe("claude");
  },
  upgrade() {
    return upgradeHarnessRecipe("claude");
  },
};
