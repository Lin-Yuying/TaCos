/**
 * Regression check for document typography/layout polish, Craft-style Agent step formatting,
 * personal automation title localization, collapsible Agent sidebar, and tab bar sizing.
 * Run: npx tsx scripts/check-typography-and-agent-ui.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zh from "../src/lib/i18n/zh";
import { extractStepPreview, formatAgentStep, groupAgentSteps } from "../src/lib/agent-step-format";
import { formatPersonalAutomationTitle } from "../src/lib/org/personal-automation-text";
import type { AgentStepFrame } from "../src/lib/ai-client";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");
const tZh = (key: string, vars?: Record<string, string | number>) => {
  let out = (zh as Record<string, string>)[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
};

// 1. Craft-style step formatting & call_tool unwrapping + consecutive grouping
const callToolStep: AgentStepFrame = {
  key: "s1",
  kind: "tool",
  title: "tacos.call_tool",
  detail: JSON.stringify({ arguments: { name: "get_project_brief", arguments: { project: "培养基-石药" } } }),
  status: "done",
};
const formattedCall = formatAgentStep(callToolStep, tZh);
assert.equal(formattedCall.action, "查看项目简报", "call_tool must unwrap target tool name");
assert.equal(formattedCall.target, "培养基-石药", "call_tool must extract target project/query");

// Historical steps whose title was unwrapped earlier while detail.arguments still held the call_tool envelope
const leakedEnvelopeStep: AgentStepFrame = {
  key: "s1b",
  kind: "tool",
  title: "tacos.get_doc",
  detail: JSON.stringify({ arguments: { name: "get_doc", arguments: { id: "123e4567-e89b-12d3-a456-426614174000" } } }),
  status: "done",
};
const formattedLeaked = formatAgentStep(leakedEnvelopeStep, tZh);
assert.equal(formattedLeaked.action, "阅读文档", "unwrapped doc tool keeps action label");
assert.equal(formattedLeaked.target, undefined, "tool name must never leak as step target");

const leakedEmptyCall: AgentStepFrame = {
  key: "s1c",
  kind: "tool",
  title: "tacos.list_memories",
  detail: JSON.stringify({ arguments: { name: "list_memories", arguments: {} } }),
  status: "done",
};
assert.equal(formatAgentStep(leakedEmptyCall, tZh).target, undefined, "list_memories must not leak tool name as target");

assert.equal(tZh("My agent"), "我的智能体", "Chinese locale must translate Agent as 智能体");
assert.equal(tZh("Message My agent"), "给我的智能体发消息", "Chinese composer placeholder uses 智能体");

const searchWithQuery: AgentStepFrame = {
  key: "s2",
  kind: "tool",
  title: "tacos.search_workspace",
  detail: JSON.stringify({ arguments: { query: "进展" } }),
  status: "done",
};
assert.deepEqual(
  { action: formatAgentStep(searchWithQuery, tZh).action, target: formatAgentStep(searchWithQuery, tZh).target },
  { action: "搜索工作区", target: "进展" }
);

const repetitiveWall: AgentStepFrame[] = [
  { key: "1", kind: "tool", title: "tacos.discover_tools", status: "done" },
  { key: "2", kind: "tool", title: "tacos.discover_tools", status: "done" },
  { key: "3", kind: "tool", title: "tacos.search_workspace", status: "done" },
  { key: "4", kind: "tool", title: "tacos.search_workspace", status: "done" },
  { key: "5", kind: "tool", title: "tacos.search_workspace", status: "done" },
  { key: "6", kind: "tool", title: "tacos.search_workspace", detail: JSON.stringify({ arguments: { query: "周报" } }), status: "done" },
  { key: "7", kind: "tool", title: "tacos.search_workspace", status: "running" },
];
const grouped = groupAgentSteps(repetitiveWall, tZh);
assert.equal(grouped.length, 4, "consecutive identical unloaded steps collapse; distinct target & running stay separate");
assert.equal(grouped[0]!.items.length, 2);
assert.equal(grouped[0]!.display.action, "加载工具定义");
assert.equal(grouped[1]!.items.length, 3);
assert.equal(grouped[1]!.display.action, "搜索工作区");
assert.equal(grouped[2]!.display.target, "周报");
assert.equal(grouped[3]!.step.status, "running");

// 1b. Server-side prefix preview extraction (works even on truncated 512-byte SQLite JSON)
const truncatedCall = '{"arguments":{"name":"get_project_brief","arguments":{"project":"培养基-石药"}},"result":"' + "x".repeat(600);
assert.deepEqual(
  extractStepPreview("tool", "tacos.call_tool", truncatedCall.slice(0, 512)),
  { title: "tacos.get_project_brief", target: "培养基-石药" }
);
const truncatedSearch = '{"arguments":{"query":"里程碑"},"result":"' + "y".repeat(600);
assert.deepEqual(
  extractStepPreview("tool", "tacos.search_workspace", truncatedSearch.slice(0, 512)),
  { title: "tacos.search_workspace", target: "里程碑" }
);

// 2. Stored English personal automation title localization
assert.equal(
  formatPersonalAutomationTitle("Every day at 9:00, sort my Inbox", tZh),
  "每天 9:00，整理我的收件箱"
);
assert.equal(
  formatPersonalAutomationTitle("Weekdays at 8:30, 检查周报", tZh),
  "工作日 8:30，检查周报"
);
assert.equal(
  formatPersonalAutomationTitle("现在有什么项目需要推进?", tZh),
  "现在有什么项目需要推进?"
);

// 3. Document page layout & Cuvii typography invariants
const docPage = read("src/components/doc-page.tsx");
assert.ok(!docPage.includes("paddingInline: compact ? undefined"), "doc-page must never wipe paddingInline to undefined");
assert.ok(docPage.includes('"--doc-pad-x"'), "doc-page must expose --doc-pad-x for comment gutter math");
assert.ok(docPage.includes("overflow-x-hidden"), "document scroll pane must prevent horizontal overflow");

const globals = read("src/app/globals.css");
assert.ok(globals.includes("--markdown-row-gap: 16px"), "doc reading paragraph gap must exceed line leading");
assert.ok(globals.includes(":not(pre) > code { font-size: 0.875em; }"), "inline code must scale proportionally");
assert.ok(globals.includes("table :not(pre) > code { font-size: 12px; }"), "table inline code stays smaller than 13px cells");
assert.ok(globals.includes("table-layout: auto;"), "tables must not force rigid 50/50 columns");
assert.ok(globals.includes(".tableWrapper { overflow-x: auto;"), "wide tables must scroll inside .tableWrapper");
assert.ok(globals.includes("var(--doc-pad-x, 40px)"), "comment gutter negative margin must stay within --doc-pad-x");

// 4. Agent UI & Tab bar invariants (1:1 Golden Ratio + TaCos monochrome spec)
const sidebar = read("src/components/thread-sidebar.tsx");
assert.ok(sidebar.includes("border-border-soft"), "ThreadSidebar uses soft hairline borders on ongoing cards");
assert.ok(sidebar.includes("h-12") && sidebar.includes("bg-surface"), "ThreadSidebar sits seamlessly inside the 48px bg-surface shell");
assert.ok(sidebar.includes("my-agent-sidebar-collapse"), "ThreadSidebar must expose collapse button");
assert.ok(sidebar.includes("@[640px]:flex"), "ThreadSidebar stays docked down to 640px content width alongside the 56px workspace rail");
assert.ok(!sidebar.includes("<AgentQuotaStrip"), "ThreadSidebar must not show confusing multi-engine quota strip at bottom");
assert.ok(sidebar.includes("my-agent-group-toggle"), "ThreadSidebar supports grouping conversations by project");
assert.ok(sidebar.includes("<AgentFace") && sidebar.includes("<AssigneeAvatar"), "ThreadSidebar distinguishes agent-initiated threads (AgentFace) from user chats (AssigneeAvatar)");
assert.ok(sidebar.includes("my-agent-ongoing") && sidebar.includes("my-agent-recent"), "ThreadSidebar organizes threads into Ongoing / Recent / Earlier lifecycle buckets");

const agentChat = read("src/components/agent-chat.tsx");
assert.ok(agentChat.includes('data-testid="composer-subscription"'), "subscription usage stays available inside model picker when reported");
assert.ok(agentChat.includes("<TurnStatus inline"), "live turn must keep running indicator visible after prose arrives");
assert.ok(agentChat.includes("buildAssistantTimeline("), "assistant turns must interleave prose and tool steps chronologically");
assert.ok(agentChat.includes("buildProcessEntries(") && agentChat.includes("ThinkingMergedRow"), "contiguous thinking and tool steps must unify into a single process trace");
assert.ok(agentChat.includes("!hasRunningStep"), "live turn must not duplicate Thinking spinner while a tool step is actively running");
assert.ok(!agentChat.includes("max-h-[208px]"), "expanded step group must not introduce a nested scrollbar");
assert.ok(!agentChat.includes("max-h-[210px]"), "model picker must not introduce a nested scrollbar");
assert.ok(agentChat.includes("scrollContent={false}") && agentChat.includes("padded={false}") && agentChat.includes('data-testid="composer-harness-models"') && agentChat.includes("nativeEffortLabel"), "harness/model popover must use 1A two-column layout with pinned native effort pills and single-scroll model list");
assert.ok(!agentChat.includes("Jump to message"), "right-side black minimap rail must be removed");
assert.ok(agentChat.includes("<AgentTurnScrubber") && agentChat.includes("data-turn-id={message.id}"), "My Agent chat must mount the refined right-edge dot-and-capsule AgentTurnScrubber");
assert.ok(agentChat.includes('data-testid="jump-to-latest"') && agentChat.includes("behavior: \"smooth\"") && agentChat.includes("<ArrowDown"), "scroll-to-bottom control must be a floating circular arrow with smooth scroll");
assert.ok(agentChat.includes('data-testid="agent-optimistic-launch"') && agentChat.includes("initialPending"), "new chat send must transition optimistically on frame 0 without blocking on SSR navigation");
assert.ok(agentChat.includes("usage.contextTokens") && read("src/lib/harness/adapters/codex-turn.ts").includes("contextTokens: lastContextTokens"), "context meter must use single-request contextTokens instead of cumulative multi-step billed input_tokens");
assert.ok(agentChat.includes("{active.temporary && ("), "Temporary toggle must not show on saved non-temporary chats");
assert.ok(agentChat.includes("<PermissionModeChip"), "unified composer must expose real write approval mode switcher");
assert.ok(agentChat.includes("<ContextRing"), "unified composer must render clickable context meter");
assert.ok(agentChat.includes('t("Context composition")'), "context popover must display context composition breakdown");
assert.ok(!agentChat.includes('t("Compact context")'), "context popover must not clutter with verbose legacy action buttons");
assert.ok(agentChat.includes("tacos-phi-stage") && agentChat.includes("tacos-phi-hero") && agentChat.includes("tacos-phi-composer"), "New chat canvas must use pure CSS Golden Ratio dual-anchor layout");
assert.ok(agentChat.includes("tacos-paper-sheet"), "My Agent main workspace must elevate as a rounded paper sheet");
assert.ok(agentChat.includes("<AgentInspector"), "My Agent workspace must expose toggleable right outputs drawer");
assert.ok(agentChat.includes("const inspectorOpen = inspectorPref ?? false;"), "right outputs drawer must default to collapsed");
assert.ok(agentChat.includes("outputCount > 0 || inspectorOpen"), "right outputs toggle appears conditionally only when outputs exist");

const inspector = read("src/components/agent-inspector.tsx");
assert.ok(!inspector.includes('t("Runtime")'), "outputs drawer must not repeat redundant Runtime summary");
assert.ok(!inspector.includes('t("Searched")'), "outputs drawer must not list search query fragments as touched objects");

const shell = read("src/components/workspace-shell.tsx");
assert.ok(shell.includes("const TAB_MIN_WIDTH = 112;"), "tab bar overflow threshold must prevent 2-char truncation");
assert.ok(shell.includes("shortLabel"), "short tab labels must be protected from shrinking into single characters");
assert.ok(shell.includes("app-tabstrip") && shell.includes("py-1"), "tab strip vertical padding prevents active tab border clipping");
assert.ok(shell.includes("useSidebarWidth(onAgentRoute)"), "WorkspaceShell must auto-fold to 56px icon rail on /agent mid-width windows");
assert.ok(shell.includes("Math.max(sidebarWidth, 120)") && shell.includes("<PanelLeftOpen"), "collapsed top-left rail must keep 120px safe clearance from macOS traffic lights with PanelLeftOpen");
assert.ok(globals.includes("min-width: 120px;"), "globals.css collapsed desktop rail min-width must be 120px");

console.log("check-typography-and-agent-ui: pass");
