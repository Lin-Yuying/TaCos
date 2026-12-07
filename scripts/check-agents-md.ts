/**
 * H-P5-28 E2E: AGENTS.md and the test runner match the harness model.
 * Run: npx tsx scripts/check-agents-md.ts
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const doc = read("AGENTS.md");
// Clean cutover: no Chat / Work mode language.
assert(!/Chat mode|Work mode|Work-mode|Chat\/Work/.test(doc), "AGENTS.md still describes Chat/Work modes");
for (const id of ["codex", "claude", "pi", "opencode", "codebuddy"]) {
  assert(doc.includes(`\`${id}\``), `AGENTS.md must name harness ${id}`);
}
assert(/qoder/i.test(doc) && /skipped/i.test(doc), "AGENTS.md must say qoder is skipped");
for (const needle of [
  "src/lib/harness",
  "harness_enabled",
  "decideToolApproval",
  "Delete always confirms",
  "loggedTurn",
  "TACOS_LOG_DIR",
  "New chat",
  "npm run check:harness",
]) {
  assert(doc.includes(needle), `AGENTS.md must mention ${needle}`);
}
assert(/--bare/.test(doc) && /never .*subscription|subscription.*never/i.test(doc), "AGENTS.md must say Claude Code runs only on an Anthropic API key");
assert(!/`dsh`/.test(doc), "AGENTS.md must not name the removed dsh harness");

const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
assert(pkg.scripts["check:harness"] === "tsx scripts/check-all.ts", "package.json needs check:harness");
assert(fs.existsSync(path.join(root, "scripts/check-all.ts")), "scripts/check-all.ts missing");

const glossary = doc.slice(doc.indexOf("## Glossary"));
assert(/\| Workspace \|/.test(glossary), "AGENTS.md glossary must define Workspace");
assert(!/\| Work space \||\| Work-space \|/.test(glossary), "Glossary Workspace must be one word");

const shell = read("src/components/workspace-shell.tsx");
const navBlock = shell.slice(shell.indexOf("data-sidebar-nav"), shell.indexOf("// Polled once by the shell"));
const sections = read("src/components/sidebar-sections.tsx");
const footerBlock = sections.slice(sections.indexOf("export function SidebarFooter"));
function after(needle: string, block: string) {
  const at = block.indexOf(needle);
  assert(at >= 0, `workspace-shell missing ${needle}`);
  return at;
}
// Snapshot design-final-20261204 p25: Inbox (with review requests), Tasks, My agent, Team, then the groups.
const navOrder = [
  't("Inbox")',
  't("Tasks")',
  't("My agent")',
  't("Team")',
  'data-sidebar-scroll',
  'sectionOrder.map(',
];
for (let i = 1; i < navOrder.length; i++) {
  assert(
    after(navOrder[i]!, navBlock) > after(navOrder[i - 1]!, navBlock),
    `Sidebar nav order: ${navOrder[i - 1]} must precede ${navOrder[i]}`
  );
}
assert(!navBlock.includes('label={t("Workspace")}'), 'Sidebar must use "Tasks", not "Workspace" as a group');
assert(!navBlock.includes('t("Your team")'), "Sidebar must not show the old Your team heading");
// p25: the reorderable sections are Projects, Docs, Plugins (Planning, Insights, Daily Papers are plugins).
assert(shell.includes('const DEFAULT_SIDEBAR_ORDER: SidebarGroup[] = ["projects", "documents", "plugins"];'), "Sidebar sections: Projects, Docs, Plugins");
assert(!navBlock.includes('t("Activity")') && !navBlock.includes('t("Daily Papers")'), "Activity is on Team; Daily Papers sits under Plugins");
assert(sections.includes('label: "Planning"') && sections.includes('label: "Insights"') && sections.includes('label: "Daily Papers"'), "Plugins section lists installed plugins");
// p25 footer: who is online, then Trash and Settings.
assert(
  /\{count\} online[\s\S]*t\("Trash"\)[\s\S]*t\("Settings"\)/.test(footerBlock),
  "Sidebar footer: online members, Trash, Settings"
);
assert(!footerBlock.includes('t("Help")'), "Help is not in the sidebar footer");
assert(!footerBlock.includes("/labels"), "Labels must not stay in the sidebar footer");
assert(!footerBlock.includes("/review"), "Review belongs under Tasks, not the footer");

const settings = read("src/components/settings-view.tsx");
assert(settings.includes('id="labels"'), "Settings must host Labels");

console.log("check-agents-md: pass");
