import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer, MCP_READ_TOOL_NAMES, MCP_WRITE_TOOL_NAMES } from "../../../../mcp/create-server";
import { assertKeyScope, errorResponse, requireApiKey } from "@/lib/api-auth";
import { ApiKeyRateLimitError, takeApiKeyToken } from "@/lib/api-key-rate-limit";
import { apiKeyHasScope, TacosError, type ApiKeyRecord } from "@/lib/issues";
import { sanitizeAgentName } from "@/lib/mcp-presence";

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: { name?: string };
};

const MAX_MCP_BODY_BYTES = 2 * 1024 * 1024;
const MAX_MCP_BATCH_ITEMS = 64;

function parseMessages(raw: string): { messages: JsonRpcMessage[] | null; tooLarge: boolean } {
  if (!raw.trim()) return { messages: null, tooLarge: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      if (parsed.length > MAX_MCP_BATCH_ITEMS) return { messages: null, tooLarge: true };
      return { messages: parsed as JsonRpcMessage[], tooLarge: false };
    }
    if (parsed && typeof parsed === "object") return { messages: [parsed as JsonRpcMessage], tooLarge: false };
    return { messages: null, tooLarge: false };
  } catch {
    return { messages: null, tooLarge: false };
  }
}

function toolCalls(messages: JsonRpcMessage[] | null): Array<JsonRpcMessage & { params: { name: string } }> {
  return (messages ?? []).filter(
    (message): message is JsonRpcMessage & { params: { name: string } } =>
      Boolean(message && typeof message === "object" && message.method === "tools/call" && typeof message.params?.name === "string")
  );
}

// Every tool call draws from the same read/write bucket as the REST surface, including
// each call in a JSON-RPC batch. initialize, tools/list and ping consume no token.
function toolCallModes(messages: JsonRpcMessage[] | null): Array<"read" | "write"> {
  const modes: Array<"read" | "write"> = [];
  for (const call of toolCalls(messages)) {
    if ((MCP_WRITE_TOOL_NAMES as readonly string[]).includes(call.params.name)) modes.push("write");
    else if ((MCP_READ_TOOL_NAMES as readonly string[]).includes(call.params.name)) modes.push("read");
  }
  return modes;
}

// A read-only key does not register write tools, so a write call would only say
// "not found". Answer a single tool call with a tool error that names the missing scope.
function readOnlyToolCallError(messages: JsonRpcMessage[] | null): Record<string, unknown> | null {
  if (!messages || messages.length !== 1) return null;
  const message = messages[0];
  if (
    !message ||
    typeof message !== "object" ||
    message.method !== "tools/call" ||
    typeof message.params?.name !== "string" ||
    !(MCP_WRITE_TOOL_NAMES as readonly string[]).includes(message.params.name)
  ) {
    return null;
  }
  return {
    jsonrpc: "2.0",
    id: message.id ?? null,
    result: {
      content: [
        {
          type: "text",
          text: 'This API key is read-only. Create a key with the "write" scope in Settings → Agent access to change data.',
        },
      ],
      isError: true,
    },
  };
}

export async function POST(req: Request) {
  let key: ApiKeyRecord;
  try {
    // The route classifies the JSON-RPC call itself, so the generic method-based
    // read/write bucket does not apply here.
    key = await requireApiKey(req, { mode: "none" });
  } catch (err) {
    return errorResponse(err);
  }

  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > MAX_MCP_BODY_BYTES) {
    return errorResponse(new TacosError("MCP request body exceeds 2 MB limit.", 413));
  }
  let rawBody = "";
  try {
    rawBody = await req.clone().text();
  } catch {
    rawBody = "";
  }
  if (Buffer.byteLength(rawBody, "utf8") > MAX_MCP_BODY_BYTES) {
    return errorResponse(new TacosError("MCP request body exceeds 2 MB limit.", 413));
  }
  const { messages, tooLarge } = parseMessages(rawBody);
  if (tooLarge) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: `JSON-RPC batch exceeds ${MAX_MCP_BATCH_ITEMS} items` } },
      { status: 400 }
    );
  }
  if (messages && messages.some((m) => !m || typeof m !== "object" || Array.isArray(m))) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      { status: 400 }
    );
  }

  const readOnly = !apiKeyHasScope(key, "write");
  try {
    if (readOnly) {
      const denied = readOnlyToolCallError(messages);
      if (denied) return Response.json(denied);
      if (toolCallModes(messages).includes("write")) {
        throw new TacosError(
          'This API key is read-only. Create a key with the "write" scope in Settings → Advanced → Agent access to change data.',
          403
        );
      }
    }
    const modes = toolCallModes(messages);
    for (const mode of modes) {
      assertKeyScope(key, mode);
      const limited = takeApiKeyToken(key.id, mode);
      if (!limited.ok) throw new ApiKeyRateLimitError(limited.retryAfterSeconds);
    }
    if (modes.length === 0) {
      const limited = takeApiKeyToken(key.id, "read");
      if (!limited.ok) throw new ApiKeyRateLimitError(limited.retryAfterSeconds);
    }
  } catch (err) {
    return errorResponse(err);
  }

  const agentName = sanitizeAgentName(req.headers.get("x-tacos-agent-name"));
  const server = createMcpServer({
    workspaceId: key.workspaceId,
    actor: { kind: "key", label: agentName ? `mcp:${agentName}` : `api:${key.name}`, via: "mcp" },
    agentName: agentName ?? key.name,
    readOnly,
    allowedProjectIds: key.projectIds,
    toolFilter: null,
    // The key stands for the person who created it; person-only actions (claim,
    // review, blockers, project ownership) act as that person, and task visibility is
    // filtered as that person too.
    viewerId: key.createdBy,
    userId: key.createdBy,
  });
  // Stateless: one server and transport per POST, no session id, no server-initiated
  // notifications. Stateful sessions are explicitly a follow-up.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
  } catch (err) {
    return errorResponse(err);
  } finally {
    await server.close().catch(() => {});
  }
}

function methodNotAllowed() {
  return Response.json(
    {
      error: "Method not allowed",
      hint: "POST JSON-RPC messages to /api/mcp with Authorization: Bearer <key>. This endpoint is stateless and does not open a GET event stream.",
    },
    { status: 405, headers: { Allow: "POST" } }
  );
}

export async function GET() {
  return methodNotAllowed();
}

export async function DELETE() {
  return methodNotAllowed();
}
