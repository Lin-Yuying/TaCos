import { touchRunnerStatus, ownsRun, runControl, runnerUserFor } from "@/lib/runner/hub";

// Asked every two seconds while a run is going, so a Stop in the browser reaches the computer.
export async function GET(request: Request) {
  const userId = await runnerUserFor(request);
  if (!userId) return Response.json({ error: "Runner token is not valid" }, { status: 401 });
  const url = new URL(request.url);
  const runId = url.searchParams.get("runId") ?? "";
  if (!(await ownsRun(userId, runId))) return Response.json({ error: "Not your run" }, { status: 403 });
  await touchRunnerStatus(userId);
  // Plan item 12: instructions go out only while the computer says the turn takes them.
  return Response.json(runControl(runId, url.searchParams.get("steerable") === "1"));
}
