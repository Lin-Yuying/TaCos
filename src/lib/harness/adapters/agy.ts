import { openAcpTurn, type AcpLaunch } from "@/lib/agent-acp";
import { writeAgyBrief } from "../brief-file";
import { findHarnessBinary, readHarnessVersion } from "../detect-bin";
import { upgradeHarnessRecipe } from "../install-recipes";
import { listHarnessModels } from "../models";
import { loggedTurn } from "../turn-log";
import type { DetectResult, HarnessAdapter, ModelOption, TurnInput } from "../types";

const LABEL = "Antigravity";
const INSTALL_HINT = "Install the Antigravity CLI (agy), then run agy once in Terminal to sign in.";

// Decision 20: agy runs over ACP (`agy acp`), not `agy -p`. Over ACP the TaCos MCP server is
// passed per session and agy's own permission requests come back as approval cards; `-p`
// cannot mount an MCP server per run and answers every request by itself.

// A TaCos tool call is already checked by TaCos's tool route (rules, Ask/Auto/Full, deletes), so
// agy's own prompt for it is answered here; anything else agy wants to do gets a card.
const TACOS_TOOL_NAME = /^(?:tacos\s*[/.:]\s*|mcp__tacos__)([a-z][a-z0-9_]*)$/i;
const KNOWN_TACOS_TOOLS = new Set([
  "add_comment",
  "claim_task",
  "create_doc",
  "create_project",
  "create_tasks",
  "delete_task",
  "edit_doc",
  "forget_memory",
  "get_doc",
  "get_overview",
  "get_task",
  "list_memories",
  "list_projects",
  "list_tasks",
  "list_workspaces",
  "remember",
  "search_workspace",
  "suggest",
  "undo_doc_edit",
  "update_overview",
  "update_tasks",
]);
const OWN_ACTIONS = new Set(["edit", "delete", "move", "execute", "read", "fetch", "search"]);

function isTacosTool(toolCall: Record<string, unknown>): boolean {
  const kind = typeof toolCall.kind === "string" ? toolCall.kind.toLowerCase() : "";
  if (OWN_ACTIONS.has(kind)) return false;
  if (toolCall.server === "tacos" || toolCall.serverName === "tacos") return true;
  const labels = [toolCall.title, toolCall.name]
    .filter((value): value is string => typeof value === "string");
  return labels.some((label) => {
    const match = TACOS_TOOL_NAME.exec(label.trim());
    return Boolean(match && KNOWN_TACOS_TOOLS.has(match[1].toLowerCase()));
  });
}

function launch(binary: string): AcpLaunch {
  return {
    harnessId: "agy",
    binary,
    args: ["acp"],
    label: LABEL,
    briefInFile: true,
    // "default" asks before edits and commands, whatever the person's own agy settings allow.
    mode: "default",
    autoAllow: isTacosTool,
  };
}

export const agyAdapter: HarnessAdapter = {
  id: "agy",
  label: LABEL,
  detect(): DetectResult {
    const binary = findHarnessBinary("agy");
    if (!binary) {
      return { id: "agy", label: LABEL, installed: false, binary: null, version: null, ready: false, error: "missing_binary", hint: INSTALL_HINT };
    }
    const version = readHarnessVersion("agy", binary);
    if (!version) {
      return { id: "agy", label: LABEL, installed: true, binary, version: null, ready: false, error: "version_unreadable", hint: INSTALL_HINT };
    }
    // The Google sign-in cannot be read ahead of a turn; a turn that needs it reports agy's own error.
    return { id: "agy", label: LABEL, installed: true, binary, version, ready: true, error: null, hint: null };
  },
  listModels(): Promise<ModelOption[]> {
    return listHarnessModels("agy");
  },
  openTurn(input: TurnInput) {
    const binary = findHarnessBinary("agy");
    // Decision 8: the brief goes into agy's rule files, the message carries only the request.
    if (binary) writeAgyBrief(input.cwd, input.prompt.system ?? "");
    return loggedTurn("agy", input, (log) => openAcpTurn(input, log, binary ? launch(binary) : { ...launch(""), binary: "" }));
  },
  // agy is not on npm and TaCos has no checked install command for it: say how, run nothing.
  async install() {
    return { ok: false, message: INSTALL_HINT };
  },
  upgrade() {
    return upgradeHarnessRecipe("agy");
  },
};
