/**
 * H-P3-17 static E2E: composer harness + model; approval follows My agent (design-final p04).
 * Run: npx tsx scripts/check-composer-harness-model-approval.ts
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const constants = read("src/lib/ai-constants.ts");
assert(constants.includes("AgentHarnessId"), "missing AgentHarnessId");
assert(constants.includes("AgentHarnessOption"), "missing AgentHarnessOption");

const ai = read("src/lib/ai.ts");
assert(ai.includes("listAgentHarnessOptions"), "missing listAgentHarnessOptions");

const page = read("src/app/[workspaceId]/agent/page.tsx");
assert(page.includes("listAgentHarnessOptions"), "agent page must load harness options");
assert(!page.includes("agentCliEngineOptions"), "agent page must not use CLI-only engine list");

const chat = read("src/components/agent-chat.tsx");
// design-final p04/06: "Harness for this chat"; approval follows My agent, so a new chat sends
// none and the server takes the agent's (agent-actions.ts).
assert(chat.includes('t("Harness for this chat")'), "composer must label the harness menu");
assert(!chat.includes("ApprovalChip"), "approval follows My agent: no approval chip");
assert(read("src/app/agent-actions.ts").includes("input.approval ?? asAgentApproval(agent.approval)"), "a new chat takes My agent's approval");
assert(chat.includes("rememberHarness"), "composer must persist harness cookie");

const client = read("src/lib/ai-client.ts");
assert(client.includes("rememberHarness"), "missing rememberHarness");
assert(client.includes("readHarnessCookie"), "missing readHarnessCookie");

console.log("check-composer-harness-model-approval: pass");
