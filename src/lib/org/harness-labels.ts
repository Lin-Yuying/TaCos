/** Harness names as the agent pages show them (design-final-20261204 p23); safe in the browser. */
export const HARNESS_LABEL: Record<string, string> = {
  codex: "Codex", pi: "Pi", dsh: "DeepSeek Harness", opencode: "OpenCode", claude: "Claude Code", codebuddy: "WorkBuddy", agy: "Antigravity", acp: "ACP agent", api: "Built-in API agent",
};

/**
 * The account a turn spends (H11): the member's own API, the harness's own login, or the
 * harness's own setup. A model picked from Settings → Model API is an "endpoint-…/model" id.
 * Claude Code and Pi never use a login; Codex, WorkBuddy and Antigravity use theirs unless an
 * API model is picked; OpenCode and ACP agents run on their own setup.
 */
export function harnessAccount(engine: string, model: string | null | undefined): "api" | "sign-in" | "own" {
  if (engine === "api" || engine === "claude" || engine === "pi" || (model ?? "").startsWith("endpoint-")) return "api";
  if (engine === "codex" || engine === "codebuddy" || engine === "agy") return "sign-in";
  return "own";
}
