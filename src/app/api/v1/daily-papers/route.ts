import { errorResponse, readJsonBody, requireApiKey } from "@/lib/api-auth";
import { TacosError } from "@/lib/tacos-error";
import { personalPluginInstalled } from "@/lib/plugins";
import { addDailyPaper, listDailyPapers } from "@/lib/daily-paper-store";

async function owner(request: Request) {
  const key = await requireApiKey(request);
  if (key.projectIds !== null) throw new TacosError("This key is restricted to projects and cannot access personal Daily Papers", 403);
  if (!personalPluginInstalled(key.workspaceId, key.createdBy, "daily-papers")) throw new TacosError("Daily Papers is not installed for this key's owner", 404);
  return { workspaceId: key.workspaceId, userId: key.createdBy, actor: `api:${key.name}`, via: "api" };
}

export async function GET(request: Request) {
  try {
    const papers = listDailyPapers(await owner(request));
    return Response.json(papers.map(({ date, doi, title, source }) => ({ date, doi, title, source })));
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const scope = await owner(request);
    const result = addDailyPaper(scope, await readJsonBody(request));
    return Response.json(result, { status: result.created ? 201 : 200 });
  } catch (error) { return errorResponse(error); }
}
