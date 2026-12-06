/**
 * H-P3-19 static E2E: delete actions always confirm, even when approval is Full.
 * Run: npx tsx scripts/check-delete-always-confirm.ts
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const tools = read("src/lib/agent-tools.ts");
const types = read("src/lib/harness/types.ts");
const codex = read("src/lib/harness/adapters/codex-turn.ts");
const cli = read("src/lib/cli-agents.ts");
const route = read("src/app/api/ai/chat/route.ts");
const consts = read("src/lib/ai-constants.ts");
const chat = read("src/components/agent-chat.tsx");

assert(tools.includes("delete?: boolean"), "AgentToolSpec must mark delete tools");
assert(tools.includes('name: "delete_task"'), "delete_task tool required");
assert(tools.includes("delete: true"), "delete_task must set delete: true");
assert(tools.includes("export function isDeleteTool"), "isDeleteTool helper required");
assert(tools.includes("case \"delete_task\""), "executeAgentTool must handle delete_task");

assert(types.includes("neverAutoApproveTools?: string[]"), "TurnInput must list never-auto tools");
assert(codex.includes("forceConfirm"), "codex-turn must force confirm for delete tools");
assert(codex.includes("neverAutoApproveTools?.includes(toolName)"), "codex-turn must read neverAutoApproveTools");
assert(codex.includes('approvalPolicy: "on-request"'), "codex Agent turns must keep on-request for MCP cards");
assert(!codex.includes('approvalPolicy: input.approval !== "full" ? "on-request" : "never"'), "codex must not skip cards on Full");

assert(cli.includes("neverAutoApprove?: string[]"), "cli agent must list never-auto tools");
assert(cli.includes("!agent.neverAutoApprove?.includes(toolName)"), "cli must force confirm delete tools");
assert(cli.includes('approvalPolicy: work ? "on-request" : "never"'), "cli Agent path must keep on-request");

assert(route.includes("neverAutoApproveTools: AGENT_TOOLS.filter((tool) => tool.delete)"), "route must pass delete tools to adapter");
// H-P4-22 removed the cli Agent path. Each harness branch must pass delete tools instead (H-P5-26).
const neverAutoCount = route.split("neverAutoApproveTools: AGENT_TOOLS.filter((tool) => tool.delete)").length - 1;
assert(neverAutoCount >= 5, `every harness branch must pass delete tools (found ${neverAutoCount})`);

assert(consts.includes("Delete actions still ask"), "Full access detail must say delete still asks");
assert(!consts.includes("No cards, and the agent may touch the machine"), "Full must not claim no cards");

// Header and sidebar both use the same confirmed delete action.
const threadMenu=read("src/components/thread-menu.tsx"),sidebar=read("src/components/thread-sidebar.tsx");
assert(chat.includes("<ThreadMenu")&&chat.includes("thread={active}"),"active thread must use the shared menu");
assert(sidebar.includes("<ThreadMenu")&&sidebar.includes("thread={thread}"),"sidebar thread must use the shared menu");
const remove=threadMenu.split("async function remove()")[1]?.split("const actions")[0]??"";
assert(remove.includes("await confirm(")&&remove.includes("thread.title")&&remove.includes("deleteAgentThreadAction"),"thread deletion must confirm its target before mutation");
assert(remove.indexOf("await confirm(")<remove.indexOf("deleteAgentThreadAction"),"confirmation must precede thread deletion");
// Skills are deleted on their page under Team › Skills (p23/06), only from a confirm dialog.
const skillsView=read("src/components/skills-view.tsx");
assert(skillsView.includes('t("Delete skill · {name}"')&&skillsView.split("deleteSkillAction(").length===2,"skill delete confirm required");
assert(skillsView.indexOf('t("Delete skill · {name}"')<skillsView.lastIndexOf("deleteSkillAction("),"the skill is deleted from its confirm dialog");

console.log("check-delete-always-confirm: pass");
