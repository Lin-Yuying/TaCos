// Agent org item 6 (decision 8): a turn's brief is written into the instruction file the
// harness reads (AGENTS.md, CODEBUDDY.md for CodeBuddy) between two HTML comments, and no
// longer passed as a system-prompt flag or prepended to the message. The brief for a task
// carries its comments, so a second run sees the first run's result comment.
// Run: npx tsx scripts/check-run-brief.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-run-brief-"));
process.env.TACOS_DATA_DIR = path.join(temp, "data");

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

// A fake harness: records its arguments, stdin and the instruction files in its working
// directory at launch, then exits. Codex speaks JSON-RPC, so it answers initialize first.
const record = path.join(temp, "record.jsonl");
function fakeBinary(name: string): string {
  const file = path.join(temp, name);
  fs.writeFileSync(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("9.9.9"); process.exit(0); }
const read = (f) => { try { return fs.readFileSync(path.join(process.cwd(), f), "utf8"); } catch { return null; } };
const save = (extra) => fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({
  name: ${JSON.stringify(name)}, cwd: process.cwd(), args,
  agents: read("AGENTS.md"), codebuddy: read("CODEBUDDY.md"), opencodeConfig: process.env.OPENCODE_CONFIG_CONTENT ?? null, ...extra,
}) + "\\n");
if (${JSON.stringify(name)} === "codex") {
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\\n")) >= 0) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      const message = JSON.parse(line);
      if (message.id === 1) console.log(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
      if (message.id === 2) { save({ params: message.params }); process.exit(0); }
    }
  });
} else {
  save({});
  process.exit(0);
}
`,
    { mode: 0o755 }
  );
  return file;
}

const SYSTEM = "BRIEF-MARKER: work on task DEMO-1 and report back.";
const BODY = "New message from the user:\nplease start";

async function drain(events: AsyncIterable<unknown>): Promise<void> {
  const timer = setTimeout(() => {
    throw new Error("an adapter did not finish within 20 s");
  }, 20_000);
  try {
    for await (const _ of events) void _;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const { BRIEF_BEGIN, BRIEF_END, briefFileName, spliceBrief, writeBriefFile } = await import(
    "../src/lib/harness/brief-file"
  );

  // 1. The block: appended after the person's own text, replaced in place, removed when empty.
  const own = "# My notes\nKeep this line.\n";
  const once = spliceBrief(own, "first brief");
  assert(once.startsWith(own) && once.includes(`${BRIEF_BEGIN}\nfirst brief\n${BRIEF_END}`), "brief appended after existing text");
  const twice = spliceBrief(once, "second brief");
  assert(twice.split(BRIEF_BEGIN).length === 2, "a second write leaves one block");
  assert(twice.includes("second brief") && !twice.includes("first brief") && twice.startsWith(own), "the block is replaced, the rest kept");
  assert(spliceBrief(twice, "second brief") === twice, "the same brief writes the same bytes");
  assert(spliceBrief(twice, "").trimEnd() === own.trimEnd(), "an empty brief removes the block");
  assert(spliceBrief("", "only") === `${BRIEF_BEGIN}\nonly\n${BRIEF_END}\n`, "a new file holds only the block");
  const dir = path.join(temp, "splice");
  writeBriefFile(dir, "codebuddy", "for codebuddy");
  assert(fs.readFileSync(path.join(dir, "CODEBUDDY.md"), "utf8").includes("for codebuddy"), "writeBriefFile writes CODEBUDDY.md");
  assert(!fs.existsSync(path.join(dir, "AGENTS.md")), "CodeBuddy gets no AGENTS.md");

  // 2. File names, per Multica's runtimeConfigPath.
  const expected = { codex: "AGENTS.md", pi: "AGENTS.md", opencode: "AGENTS.md", dsh: "AGENTS.md", codebuddy: "CODEBUDDY.md" } as const;
  for (const [id, name] of Object.entries(expected)) {
    assert(briefFileName(id as keyof typeof expected) === name, `${id} reads ${name}`);
  }
  assert(briefFileName("acp") === null, "agy (ACP) is left to item 14");

  // 3. Each adapter writes the brief before launch and passes it nowhere else.
  const env: Record<string, string> = {
    codex: "TACOS_CODEX_BIN",
    pi: "TACOS_PI_BIN",
    opencode: "TACOS_OPENCODE_BIN",
    dsh: "TACOS_DSH_BIN",
    codebuddy: "TACOS_CODEBUDDY_BIN",
  };
  for (const [id, variable] of Object.entries(env)) process.env[variable] = fakeBinary(id);
  const { getHarnessAdapter } = await import("../src/lib/harness");
  for (const id of Object.keys(env) as (keyof typeof expected)[]) {
    const adapter = getHarnessAdapter(id);
    assert(adapter, `${id} adapter is registered`);
    const cwd = path.join(temp, "turns", id);
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(cwd, expected[id]), "# Project notes\n");
    await drain(
      adapter.openTurn({
        sessionId: `thread-${id}`,
        cwd,
        prompt: { system: SYSTEM, body: BODY },
        model: null,
        approval: "ask",
        isTurnApproved: () => false,
        waitForApproval: async () => "deny",
        // Plan item 22: the mounted skills' folders; only Pi takes them as arguments.
        skillDirs: [path.join(cwd, ".agents/skills/run-the-test-suite")],
      })
    );
  }
  const launches = fs
    .readFileSync(record, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { name: string; cwd: string; args: string[]; agents: string | null; codebuddy: string | null; opencodeConfig: string | null; params?: Record<string, unknown> });
  for (const id of Object.keys(env)) {
    const launch = launches.find((item) => item.name === id);
    assert(launch, `${id} was launched`);
    const file = id === "codebuddy" ? launch.codebuddy : launch.agents;
    assert(file?.startsWith("# Project notes\n") && file.includes(SYSTEM) && file.includes(BRIEF_BEGIN), `${id} found the brief in ${expected[id as keyof typeof expected]} at launch`);
    assert(!launch.args.join(" ").includes("BRIEF-MARKER"), `${id} got no brief in its arguments`);
    assert(!launch.args.includes("--system-prompt"), `${id} got no --system-prompt`);
    if (id === "pi") assert(launch.args.join(" ").includes(`--skill ${path.join(launch.cwd, ".agents/skills/run-the-test-suite")}`) || launch.args.some((arg, i) => arg === "--skill" && launch.args[i + 1]?.endsWith(".agents/skills/run-the-test-suite")), "pi gets --skill for each mounted skill");
    if (id === "codex") assert(launch.params && !("baseInstructions" in launch.params), "codex thread/start has no baseInstructions");
    if (id === "opencode") {
      // OPENCODE_DISABLE_PROJECT_CONFIG also hides the folder's AGENTS.md, so the config names it.
      const config = JSON.parse(launch.opencodeConfig ?? "{}") as { instructions?: string[] };
      const named = (config.instructions ?? []).map((file) => path.join(fs.realpathSync(path.dirname(file)), path.basename(file)));
      assert(named.includes(path.join(launch.cwd, "AGENTS.md")), "opencode config names the brief file");
    }
  }

  // 4. A second run of a task sees the first run's result comment in its brief.
  const { getDb } = await import("../src/db/client");
  const { projects, users, workspaceMembers, workspaces } = await import("../src/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const lib = await import("../src/lib/issues");
  const { agentContext } = await import("../src/lib/ai");
  const db = getDb();
  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, ws));
  const [adminRow] = await db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.role, "admin")))
    .limit(1);
  const [admin] = await db.select().from(users).where(eq(users.id, adminRow.id));
  const human = { kind: "user" as const, userId: admin.id, displayName: admin.displayName };
  const { issue } = await lib.createIssue(ws, { title: "Brief task", description: "Find the sample size.", project: project.key, assigneeIds: [admin.id] }, human);
  await lib.addComment(ws, issue.id, "Use the 2024 cohort.", human);
  await lib.addComment(ws, issue.id, "RESULT-OF-RUN-1: sample size is 48.", { kind: "key", label: "Helper", via: "mcp", byAgent: true });
  const brief = await agentContext({
    workspaceId: ws,
    userId: admin.id,
    workspaceName: workspace.name,
    workspaceKey: workspace.key,
    userName: admin.displayName,
    project: { id: project.id, name: project.name, key: project.key },
    focusIssueId: issue.id,
  });
  assert(brief.includes("Find the sample size."), "the brief has the task description");
  assert(brief.includes("Use the 2024 cohort."), "the brief has the person's comment");
  assert(brief.includes("RESULT-OF-RUN-1: sample size is 48."), "the brief has the first run's result comment");
  assert(brief.indexOf("Use the 2024 cohort.") < brief.indexOf("RESULT-OF-RUN-1"), "comments run oldest first");
  assert(/Agent Helper, \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:/.test(brief), "an agent's comment is labelled as the agent's");

  console.log("check-run-brief: pass (block splice, file per harness, 5 adapters read the brief from the file only, comments and the earlier result in the brief)");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
