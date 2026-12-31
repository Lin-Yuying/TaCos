import type { AgentStepFrame } from "@/lib/ai-client";

export type StepIconKind = "search" | "read" | "write" | "command" | "tool" | "info";

export type FormattedStep = {
  action: string;
  target?: string;
  monoTarget?: boolean;
  iconKind: StepIconKind;
};

export type GroupedStepItem = {
  key: string;
  step: AgentStepFrame;
  items: AgentStepFrame[];
  display: FormattedStep;
};

type Translator = (key: string, vars?: Record<string, string | number>) => string;

const TOOL_LABELS: Record<string, { label: string; iconKind: StepIconKind }> = {
  search_workspace: { label: "Search workspace", iconKind: "search" },
  discover_tools: { label: "Discover tools", iconKind: "info" },
  call_tool: { label: "Run tool", iconKind: "tool" },
  list_projects: { label: "List projects", iconKind: "read" },
  get_project: { label: "Read project", iconKind: "read" },
  get_project_brief: { label: "Read project brief", iconKind: "read" },
  create_project: { label: "Create project", iconKind: "write" },
  update_project: { label: "Update project", iconKind: "write" },
  list_project_updates: { label: "Read project updates", iconKind: "read" },
  post_project_update: { label: "Post project update", iconKind: "write" },
  list_overview_comments: { label: "Read overview comments", iconKind: "read" },
  list_milestones: { label: "List milestones", iconKind: "read" },
  list_tasks: { label: "List tasks", iconKind: "read" },
  list_issues: { label: "List tasks", iconKind: "read" },
  list_project_tasks: { label: "List project tasks", iconKind: "read" },
  get_task: { label: "Read task", iconKind: "read" },
  get_issue: { label: "Read task", iconKind: "read" },
  create_tasks: { label: "Create task", iconKind: "write" },
  create_issue: { label: "Create task", iconKind: "write" },
  update_tasks: { label: "Update task", iconKind: "write" },
  update_issue: { label: "Update task", iconKind: "write" },
  delete_task: { label: "Delete task", iconKind: "write" },
  delete_issue: { label: "Delete task", iconKind: "write" },
  claim_task: { label: "Claim task", iconKind: "write" },
  claim_issue: { label: "Claim task", iconKind: "write" },
  release_task: { label: "Release task", iconKind: "write" },
  release_issue: { label: "Release task", iconKind: "write" },
  set_task_fields: { label: "Update task fields", iconKind: "write" },
  set_review_state: { label: "Update review", iconKind: "write" },
  report_blocker: { label: "Report blocker", iconKind: "write" },
  add_comment: { label: "Add comment", iconKind: "write" },
  add_page_comment: { label: "Comment on document", iconKind: "write" },
  list_docs: { label: "List documents", iconKind: "read" },
  list_pages: { label: "List documents", iconKind: "read" },
  get_doc: { label: "Read document", iconKind: "read" },
  get_page: { label: "Read document", iconKind: "read" },
  create_doc: { label: "Create document", iconKind: "write" },
  create_page: { label: "Create document", iconKind: "write" },
  edit_doc: { label: "Edit document", iconKind: "write" },
  update_page: { label: "Edit document", iconKind: "write" },
  undo_doc_edit: { label: "Undo document edit", iconKind: "write" },
  get_overview: { label: "Read overview", iconKind: "read" },
  update_overview: { label: "Update overview", iconKind: "write" },
  list_board_messages: { label: "Read message board", iconKind: "read" },
  post_board_message: { label: "Post message", iconKind: "write" },
  pin_board_message: { label: "Pin message", iconKind: "write" },
  react_board_message: { label: "React to message", iconKind: "write" },
  react_comment: { label: "React to comment", iconKind: "write" },
  list_artifacts: { label: "List artifacts", iconKind: "read" },
  fetch_artifact: { label: "Read artifact", iconKind: "read" },
  publish_artifact: { label: "Publish artifact", iconKind: "write" },
  list_workspaces: { label: "List workspaces", iconKind: "read" },
  list_members: { label: "List members", iconKind: "read" },
  list_labels: { label: "List labels", iconKind: "read" },
  list_memories: { label: "Check memory", iconKind: "read" },
  remember: { label: "Save memory", iconKind: "write" },
  forget_memory: { label: "Forget memory", iconKind: "write" },
  add_dependency: { label: "Add dependency", iconKind: "write" },
  remove_dependency: { label: "Remove dependency", iconKind: "write" },
  list_skills: { label: "List skills", iconKind: "read" },
  list_inbox: { label: "Check inbox", iconKind: "read" },
  upsert_milestone: { label: "Update milestone", iconKind: "write" },
  record_project_note: { label: "Record project note", iconKind: "write" },
  list_project_notes: { label: "Read project notes", iconKind: "read" },
  list_peer_threads: { label: "List peer chats", iconKind: "read" },
  send_peer_message: { label: "Message teammate's agent", iconKind: "write" },
  suggest: { label: "Post suggestion", iconKind: "write" },
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseStepJson(detail: string | undefined): Record<string, unknown> | null {
  if (!detail) return null;
  try {
    return asRecord(JSON.parse(detail));
  } catch {
    return null;
  }
}

function firstString(obj: Record<string, unknown> | null, keys: string[]): string | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function clip(value: string, max = 48): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Unwraps proxy `call_tool({ name, arguments })` envelopes both when `toolName` is still
 * `"call_tool"` and for historical persisted steps whose title was unwrapped earlier while
 * `detail.arguments` kept the outer `{ name: "<toolName>", arguments: {...} }` object.
 */
function unwrapCallTool(
  toolName: string,
  args: Record<string, unknown> | null
): { toolName: string; args: Record<string, unknown> | null } {
  if (!args) return { toolName, args };
  const innerName = firstString(args, ["name", "tool"]);
  const hasNestedArgs = "arguments" in args || "args" in args;
  const nested = asRecord(args.arguments) ?? asRecord(args.args);
  if (toolName === "call_tool" && innerName) {
    return { toolName: innerName, args: nested ?? {} };
  }
  if (innerName && innerName === toolName && (hasNestedArgs || Object.keys(args).length === 1)) {
    return { toolName, args: nested ?? {} };
  }
  return { toolName, args };
}

function cleanTarget(toolName: string, raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === toolName || trimmed in TOOL_LABELS) return undefined;
  return trimmed;
}

function extractToolTarget(toolName: string, args: Record<string, unknown> | null): string | undefined {
  if (!args) return undefined;
  if (toolName === "search_workspace") {
    return cleanTarget(toolName, firstString(args, ["query", "q", "keyword", "text"]));
  }
  if (toolName === "discover_tools") {
    const cat = firstString(args, ["category", "name"]);
    if (cat) return cat;
    const names = args.names ?? args.tools;
    if (Array.isArray(names)) {
      const list = names.filter((x): x is string => typeof x === "string" && Boolean(x.trim()));
      if (list.length) return list.slice(0, 3).join(", ");
    }
    return undefined;
  }
  if (toolName === "create_tasks" || toolName === "update_tasks") {
    const items = args.items ?? args.tasks ?? args.updates;
    if (Array.isArray(items) && items.length > 0) {
      const first = asRecord(items[0]);
      const title = firstString(first, ["title", "identifier", "id"]);
      if (title) return items.length > 1 ? `${clip(title, 32)} (+${items.length - 1})` : title;
    }
  }
  if (toolName === "get_doc" || toolName === "get_page") {
    const title = firstString(args, ["title"]);
    if (title) return title;
    const id = firstString(args, ["id"]);
    return id && !UUID_RE.test(id) ? id : undefined;
  }
  if (toolName === "list_memories") {
    return cleanTarget(toolName, firstString(args, ["kind", "status"]));
  }
  if (
    toolName === "get_project_brief" ||
    toolName === "get_overview" ||
    toolName === "list_board_messages" ||
    toolName === "list_artifacts" ||
    toolName === "list_project_updates" ||
    toolName === "list_overview_comments" ||
    toolName === "list_milestones" ||
    toolName === "list_docs" ||
    toolName === "list_pages"
  ) {
    return cleanTarget(toolName, firstString(args, ["project", "q", "query", "workspace"]));
  }
  if (toolName === "list_tasks" || toolName === "list_issues" || toolName === "list_project_tasks") {
    return cleanTarget(toolName, firstString(args, ["q", "query", "project", "status"]));
  }
  if (toolName === "list_projects" || toolName === "list_workspaces") {
    return cleanTarget(toolName, firstString(args, ["workspace"]));
  }
  return cleanTarget(
    toolName,
    firstString(args, ["query", "title", "identifier", "project", "key", "path", "file", "name", "body"])
  );
}

function extractKeyFromPrefix(prefix: string, key: string): string | undefined {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const match = re.exec(prefix);
  if (!match) return undefined;
  try {
    const decoded = JSON.parse(`"${match[1]}"`) as string;
    return decoded.trim() || undefined;
  } catch {
    return match[1]?.trim() || undefined;
  }
}

/**
 * Extracts unwrapped tool title + short argument target from either full JSON detail or a
 * truncated SQLite prefix (e.g. `substr(detail, 1, 512)`), so historical steps render in
 * Craft Agents two-layer format without sending megabytes of tool output over the wire.
 */
export function extractStepPreview(
  kind: AgentStepFrame["kind"],
  title: string,
  detailPrefix: string | null | undefined
): { title: string; target?: string } {
  if (kind !== "tool" || !detailPrefix) return { title };
  const parsed = parseStepJson(detailPrefix);
  const dot = title.indexOf(".");
  const server = dot > 0 ? title.slice(0, dot) : "";
  let toolName = dot > 0 ? title.slice(dot + 1) : title;
  let target: string | undefined;

  if (parsed) {
    const unwrapped = unwrapCallTool(toolName, asRecord(parsed.arguments) ?? parsed);
    toolName = unwrapped.toolName;
    target = extractToolTarget(toolName, unwrapped.args);
  } else {
    // Prefix was truncated before closing braces (e.g. large tool result): scan leading arguments block.
    let argsSlice = detailPrefix.slice(0, 512);
    // Stop before `"result":` so result text fields never masquerade as tool arguments.
    const resultIdx = argsSlice.indexOf('"result"');
    if (resultIdx > 0) argsSlice = argsSlice.slice(0, resultIdx);

    const wrappedName = extractKeyFromPrefix(argsSlice, "name") ?? extractKeyFromPrefix(argsSlice, "tool");
    const isWrappedEnvelope =
      toolName === "call_tool" ||
      (wrappedName && wrappedName === toolName && /"arguments"\s*:\s*\{/.test(argsSlice.slice(argsSlice.indexOf(wrappedName))));
    if (isWrappedEnvelope) {
      if (toolName === "call_tool" && wrappedName) toolName = wrappedName;
      const innerMatch = /"arguments"\s*:\s*\{/.exec(argsSlice.slice(argsSlice.indexOf(wrappedName ?? "")));
      if (innerMatch) {
        argsSlice = argsSlice.slice(argsSlice.indexOf(wrappedName ?? "") + innerMatch.index);
      } else {
        argsSlice = "";
      }
    }

    const keys = toolName === "search_workspace"
      ? ["query", "q", "keyword", "text"]
      : toolName === "discover_tools"
        ? ["category", "name"]
        : toolName === "get_doc" || toolName === "get_page"
          ? ["title"]
          : toolName === "list_memories"
            ? ["kind", "status"]
            : ["query", "q", "title", "identifier", "project", "key", "path", "file", "body"];
    for (const k of keys) {
      const found = cleanTarget(toolName, extractKeyFromPrefix(argsSlice, k));
      if (found) { target = found; break; }
    }
  }

  const nextTitle = server ? `${server}.${toolName}` : toolName;
  return { title: nextTitle, target: target ? clip(target, 44) : undefined };
}

export function formatAgentStep(step: AgentStepFrame, t: Translator): FormattedStep {
  const compacted = /^Context compacted: (\d+) earlier messages summarized$/.exec(step.title);
  if (compacted) {
    return {
      action: t("Context compacted: {count} earlier messages summarized", { count: compacted[1]! }),
      iconKind: "info",
    };
  }

  if (step.kind === "command") {
    const cmd = step.title.replace(/^\$\s*/, "").trim();
    return {
      action: t("Run command"),
      target: cmd ? clip(cmd, 56) : undefined,
      monoTarget: true,
      iconKind: "command",
    };
  }

  if (step.kind === "file") {
    const match = /^(Edited|Wrote|Created|Read|Viewed|Deleted)\s+(.+)$/.exec(step.title);
    if (match) {
      const verb = match[1]!;
      const isWrite = verb === "Edited" || verb === "Wrote" || verb === "Created" || verb === "Deleted";
      return {
        action: t(verb),
        target: clip(match[2]!, 52),
        monoTarget: true,
        iconKind: isWrite ? "write" : "read",
      };
    }
    return {
      action: t("File change"),
      target: step.title !== "File change" ? clip(step.title, 52) : undefined,
      monoTarget: true,
      iconKind: "write",
    };
  }

  const searchPrefix = /^Search:\s*(.+)$/.exec(step.title);
  if (searchPrefix) {
    return {
      action: t("Web search"),
      target: clip(searchPrefix[1]!, 48),
      iconKind: "search",
    };
  }

  if (step.kind === "tool") {
    const parsed = parseStepJson(step.detail);
    const dot = step.title.indexOf(".");
    const server = dot > 0 ? step.title.slice(0, dot) : "";
    const initialTool = dot > 0 ? step.title.slice(dot + 1) : step.title;
    const unwrapped = unwrapCallTool(initialTool, asRecord(parsed?.arguments) ?? parsed);
    const toolName = unwrapped.toolName;
    const rawArgs = unwrapped.args;

    const mapped = TOOL_LABELS[toolName];
    const targetRaw = extractToolTarget(toolName, rawArgs) ?? cleanTarget(toolName, step.target);
    const target = targetRaw ? clip(targetRaw, 44) : undefined;
    if (mapped) {
      return {
        action: t(mapped.label),
        target,
        monoTarget: toolName === "discover_tools" || toolName === "get_task" || toolName === "get_issue",
        iconKind: mapped.iconKind,
      };
    }

    // Other MCP or custom tool: show clean tool name without noisy server prefix when obvious.
    const cleanName = toolName.replace(/_/g, " ");
    return {
      action: server && server !== "tacos" && server !== "mcp" ? `${server} · ${cleanName}` : t(step.title),
      target,
      monoTarget: !target,
      iconKind: "tool",
    };
  }

  return { action: t(step.title), iconKind: "info" };
}

/**
 * Collapses consecutive identical low-detail steps (e.g. 5 repeated `search_workspace` calls
 * without distinct targets, or consecutive `discover_tools` calls) into one clean scannable row
 * with a repeat count while preserving every underlying step for inspection.
 */
export function groupAgentSteps(steps: AgentStepFrame[], t: Translator): GroupedStepItem[] {
  const out: GroupedStepItem[] = [];
  for (const step of steps) {
    const display = formatAgentStep(step, t);
    const prev = out[out.length - 1];
    const canGroup =
      prev &&
      step.status === "done" &&
      prev.step.status === "done" &&
      prev.step.kind === step.kind &&
      prev.display.action === display.action &&
      (prev.display.target ?? "") === (display.target ?? "");
    if (canGroup) {
      prev.items.push(step);
      prev.step = step;
    } else {
      out.push({ key: step.key, step, items: [step], display });
    }
  }
  return out;
}
