// design-final p04/01–06: every composer on the My agent page (a new chat and an open one) has
// one chip for harness, model and reasoning effort ("Harness for this chat"). Approval follows
// My agent's settings, so there is no approval chip. Switching the harness in an open chat
// keeps its session (H-P3-18).
import fs from "node:fs";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const chat = fs.readFileSync("src/components/agent-chat.tsx", "utf8");
assert((chat.match(/<ChatHarnessChip\b/g) ?? []).length >= 2, "the one harness chip shows in the new and the open composer");
assert(!/<(HarnessChip|ModelChip|ApprovalChip)\b/.test(chat), "no separate harness, model or approval chips");
assert(chat.includes('data-testid="composer-harness"'), "harness chip needs data-testid composer-harness");
const one = chat.slice(chat.indexOf("function ChatHarnessChip("), chat.indexOf("function TemporaryToggle("));
for (const label of ["Harness for this chat", "Model", "Reasoning effort", "Change the default in My agent settings", "Not set up"]) {
  assert(one.includes(`t("${label}")`), `the harness chip's menu has "${label}"`);
}
assert(chat.includes("setAgentThreadEngineAction(workspaceId, active.id, next)"), "harness switch must keep the session");
console.log("check-composer-harness-chip: pass");
