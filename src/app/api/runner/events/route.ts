import { ownsRun, pushRunEvents, runCancelled, runnerUserFor } from "@/lib/runner/hub";
import type { RunEvents } from "@/lib/runner/protocol";

const MAX_EVENT_BATCH = 512;
const MAX_EVENTS_BODY_BYTES = 4 * 1024 * 1024;

export async function POST(request: Request) {
  const userId = await runnerUserFor(request);
  if (!userId) return Response.json({ error: "Runner token is not valid" }, { status: 401 });
  const len = Number(request.headers.get("content-length") ?? 0);
  if (len > MAX_EVENTS_BODY_BYTES) return Response.json({ error: "Event batch too large" }, { status: 413 });
  const raw = await request.text().catch(() => "");
  if (Buffer.byteLength(raw, "utf8") > MAX_EVENTS_BODY_BYTES) {
    return Response.json({ error: "Event batch too large" }, { status: 413 });
  }
  let body: RunEvents | null = null;
  try {
    body = JSON.parse(raw) as RunEvents | null;
  } catch {
    body = null;
  }
  if (!body?.runId || !Array.isArray(body.events)) {
    return Response.json({ error: "runId and events are required" }, { status: 400 });
  }
  if (body.events.length > MAX_EVENT_BATCH) {
    return Response.json({ error: "Too many events in one batch" }, { status: 413 });
  }
  if (!(await ownsRun(userId, body.runId))) return Response.json({ error: "Not your run" }, { status: 403 });
  try{await pushRunEvents(body.runId, body.events,body.sequence);}catch(error){return Response.json({error:error instanceof Error?error.message:"Event batch rejected"},{status:409});}
  return Response.json({ cancelled: runCancelled(body.runId),sequence:body.sequence }, { headers: { "Cache-Control": "private, no-store" } });
}
