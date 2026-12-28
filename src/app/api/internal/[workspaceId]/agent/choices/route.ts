import { requireWorkspace } from "@/lib/auth";
import { listAgentHarnessOptions } from "@/lib/ai";
import { AGENT_HARNESS_IDS } from "@/lib/ai-constants";
import { listCodexSkills } from "@/lib/cli-agents";
import { harnessModelListStale, listComposerModels } from "@/lib/harness/models";
import type { HarnessId } from "@/lib/harness/types";
import { modelAccessFor } from "@/lib/model-keys";
import { runnerViewFor } from "@/lib/runner/hub";
import { isServerMode } from "@/lib/server-mode";
import { TacosError } from "@/lib/issues";

export async function GET(request: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  try {
    const { user } = await requireWorkspace(workspaceId);
    const search = new URL(request.url).searchParams;
    if (search.get("skills") === "1") {
      const skills = isServerMode() ? (await runnerViewFor(user.id)).capabilities?.skills ?? [] : await listCodexSkills();
      return Response.json({ skills });
    }
    const candidate = search.get("engine");
    if (!candidate || !(AGENT_HARNESS_IDS as readonly string[]).includes(candidate)) {
      return Response.json({ error: "Unknown harness" }, { status: 400 });
    }
    const engine = candidate as HarnessId;
    const available = await listAgentHarnessOptions(workspaceId, user.id);
    if (!available.some((option) => option.id === engine && option.available)) {
      return Response.json({ error: "Harness is not available" }, { status: 403 });
    }
    if (isServerMode()) {
      const models = (await runnerViewFor(user.id)).capabilities?.models?.[engine] ?? [];
      return Response.json({ models, stale: models.length === 0 });
    }
    const models = (await listComposerModels([engine], await modelAccessFor(user.id, engine)))[engine] ?? [];
    return Response.json({ models, stale: !models.length || harnessModelListStale(engine) });
  } catch (error) {
    return Response.json({ error: "Could not load Agent options" }, { status: error instanceof TacosError ? error.status : 500 });
  }
}
