import {
  AGENT_TOOLS,
  discoverAgentTools,
  executeAgentTool,
  listProgressiveAgentTools,
  namesWriteTarget,
  NO_WRITE_TARGET,
  reachesOtherPeople,
  writesElsewhere,
} from "@/lib/agent-tools";
import { decideToolApproval, deniedText } from "@/lib/agent-tool-policy";
import { toolRulesForThread } from "@/lib/org/tool-rules";
import {
  newApprovalRequestId,
  publishToolApproval,
  resolveAgentToolGrant,
  waitForAgentApproval,
} from "@/lib/agent-sessions";

// The Codex/Pi MCP shim calls this from a child process, not from a browser: the bearer
// token is issued per Agent turn and pins the call to one thread, project and person.
// Nothing here trusts the caller's idea of which workspace it is talking to.
// H-P4-21: write/delete tools wait for a browser card when the harness has no elicitation.

function grantFor(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  return token ? resolveAgentToolGrant(token) : null;
}

function unauthorized() {
  return Response.json({ error: "Agent tool session expired" }, { status: 401 });
}

function denied(message: string) {
  return Response.json({
    content: [{ type: "text", text: message }],
    isError: true,
  });
}

const APPROVAL_MS_HEADER = "x-tacos-approval-ms";

export async function GET(request: Request) {
  const grant = grantFor(request);
  if (!grant) return unauthorized();
  const full = new URL(request.url).searchParams.get("full") === "1";
  const tools = full
    ? AGENT_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }))
    : listProgressiveAgentTools({
        hasProject: Boolean(grant.projectId),
        readOnly: Boolean(grant.readOnly),
      });
  return Response.json({ tools });
}

export async function POST(request: Request) {
  const grant = grantFor(request);
  if (!grant) return unauthorized();
  let body: { name?: unknown; arguments?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }
  let name = typeof body.name === "string" ? body.name.trim() : "";
  let toolArgs: unknown = body.arguments;
  if (!name) return Response.json({ error: "Tool name is required" }, { status: 400 });

  if (name === "discover_tools") {
    return Response.json({
      content: [{ type: "text", text: discoverAgentTools(toolArgs, { readOnly: Boolean(grant.readOnly) }) }],
    });
  }
  if (name === "call_tool") {
    const inner =
      toolArgs && typeof toolArgs === "object" && !Array.isArray(toolArgs)
        ? (toolArgs as { name?: unknown; arguments?: unknown })
        : {};
    name = typeof inner.name === "string" ? inner.name.trim() : "";
    toolArgs = inner.arguments !== undefined ? inner.arguments : {};
    if (!name || name === "call_tool") {
      return denied('call_tool requires a concrete target tool "name".');
    }
    if (name === "discover_tools") {
      return Response.json({
        content: [{ type: "text", text: discoverAgentTools(toolArgs, { readOnly: Boolean(grant.readOnly) }) }],
      });
    }
  }

  const spec = AGENT_TOOLS.find((tool) => tool.name === name);
  if (!spec) {
    return denied(`Unknown tool "${name}"`);
  }

  // Refused here, so nobody is asked to approve a write that cannot run.
  if (spec.write && !spec.memory && !namesWriteTarget(toolArgs)) return denied(NO_WRITE_TARGET);

  const toolContext = {
    workspaceId: grant.workspaceId,
    projectId: grant.projectId,
    projectKey: grant.projectKey,
    userId: grant.userId,
    threadId: grant.threadId,
    readOnly: grant.readOnly,
    allowCrossWorkspace: grant.allowCrossWorkspace,
    allowedProjectIds: grant.allowedProjectIds,
    allowPrivateDocs: grant.allowPrivateDocs,
    agentId: grant.agentId,
  };
  let approvalMs = 0;
  // Plan items 10–11: a proactive run only reads; a personal agent's Deny rule refuses.
  const threadRules = toolRulesForThread(grant.threadId, grant.userId);
  let decision = decideToolApproval(spec, grant, threadRules);
  // Influence-radius guard: assigning tasks to other teammates falls under the outreach ("comments") rule.
  if (decision !== "deny" && (await reachesOtherPeople(toolContext, name, toolArgs))) {
    const outreachRule = threadRules.add_comment;
    if (outreachRule === "deny") decision = "deny";
    else if (outreachRule === "ask" || (!outreachRule && grant.approval === "ask")) decision = "confirm";
  }
  if (decision === "deny") return denied(deniedText(name, grant));
  // TaCos mediates approval for every harness. Delete always confirms (H-P5-26), and so does a
  // write to another workspace/project: text read in one scope must not reach into another unasked.
  if (decision === "confirm" || (spec.write && (await writesElsewhere(toolContext, name, toolArgs)))) {
    const requestId = newApprovalRequestId();
    const card = {
      requestId,
      tool: `tacos.${name}`,
      message: `Allow tool "${name}"?`,
      description: spec.description,
      params: toolArgs,
    };
    publishToolApproval(grant.threadId, card, { ttlMs: grant.approvalWaitMs });
    const askedAt = Date.now();
    const decision = await waitForAgentApproval(requestId, {
      signal: request.signal,
      timeoutMs: grant.approvalWaitMs,
      owner: { workspaceId: grant.workspaceId, threadId: grant.threadId, userId: grant.userId },
    });
    approvalMs = Date.now() - askedAt;
    if (decision !== "accept") {
      const refused = denied(`The person denied tool "${name}".`);
      refused.headers.set(APPROVAL_MS_HEADER, String(approvalMs));
      return refused;
    }
  }

  try {
    const result = await executeAgentTool(toolContext, name, toolArgs);
    return Response.json(
      {
        content: [{ type: "text", text: result.text }],
        ...(result.isError ? { isError: true } : {}),
      },
      // The turn's timing log counts time spent waiting for a person apart from the network.
      { headers: { [APPROVAL_MS_HEADER]: String(approvalMs) } }
    );
  } catch (err) {
    // Tool failures are part of the conversation, not a crash: hand the model the
    // message so it can explain itself or try a different call.
    return Response.json({
      content: [{ type: "text", text: err instanceof Error ? err.message : "The tool failed." }],
      isError: true,
    });
  }
}
