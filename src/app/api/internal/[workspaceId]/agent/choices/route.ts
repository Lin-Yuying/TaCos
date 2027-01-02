import { requireWorkspace } from "@/lib/auth";
import { listAgentHarnessOptions } from "@/lib/ai";
import { agentApiModels } from "@/lib/agent-api-config";
import { AGENT_ENGINE_IDS, type AgentEngineId, type CodexModel } from "@/lib/ai-constants";
import { listLocalSkills } from "@/lib/cli-agents";
import { listPinnedLocalSkills, listSkills } from "@/lib/org/skills";
import { HARNESS_META } from "@/lib/harness/meta";
import { commandsForHarness } from "@/lib/harness/commands";
import { discoverHarnessCommands, getRuntimeDiscoveredCommands } from "@/lib/harness/discover-commands";
import { harnessModelListStale, listComposerModels } from "@/lib/harness/models";
import { getPersonalHarnessPrefs } from "@/lib/harness/prefs";
import type { HarnessId } from "@/lib/harness/types";
import { modelAccessFor } from "@/lib/model-keys";
import { runSkillOpOnRunner, runnerViewFor } from "@/lib/runner/hub";
import { isServerMode } from "@/lib/server-mode";
import { TacosError } from "@/lib/issues";

export async function GET(request: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  try {
    const { user } = await requireWorkspace(workspaceId);
    const search = new URL(request.url).searchParams;
    if (search.get("skills") === "1") {
      const forceRefresh = search.get("refresh") === "1";
      if (isServerMode() && forceRefresh) {
        await runSkillOpOnRunner(workspaceId, user.id, { kind: "skill-op", op: "refresh" }).catch(() => null);
      }
      const localSkills = isServerMode()
        ? (await runnerViewFor(user.id)).capabilities?.skills ?? []
        : await listLocalSkills({ force: forceRefresh });
      const rawTeam = listSkills(workspaceId, user.id);
      const teamSkills = rawTeam.map((skill) => ({
        name: /[^\x00-\x7f]/.test(skill.name) ? skill.name : skill.slug,
        path: `workspace:${skill.id}`,
        description: skill.description || skill.name,
        scope: "workspace" as const,
        managed: false,
        updatedAt: skill.updatedAt,
      }));
      const seen = new Set(rawTeam.flatMap((s) => [s.slug.toLowerCase(), s.name.toLowerCase()]));
      const merged = [
        ...teamSkills,
        ...localSkills.filter((s) => !seen.has(s.name.toLowerCase())),
      ];
      return Response.json({
        skills: merged,
        pinnedLocalSlugs: listPinnedLocalSkills(workspaceId, user.id),
      });
    }
    const candidate = search.get("engine");
    if (!candidate || !(AGENT_ENGINE_IDS as readonly string[]).includes(candidate)) {
      return Response.json({ error: "Unknown harness" }, { status: 400 });
    }
    const engine = candidate as AgentEngineId;
    if (engine === "api") {
      const apiModels = await agentApiModels(user.id);
      const models: CodexModel[] = apiModels.map((model, index) => ({
        slug: model.id,
        label: model.label,
        description: model.description,
        defaultEffort: "",
        efforts: [],
        priority: index,
        fast: false,
      }));
      return Response.json({ models, commands: commandsForHarness("api"), stale: false });
    }
    const available = await listAgentHarnessOptions(workspaceId, user.id);
    if (!available.some((option) => option.id === engine && option.available)) {
      return Response.json({ models: [], commands: commandsForHarness(engine), stale: false, unavailable: true });
    }
    const harnessId = engine as HarnessId;
    if (isServerMode()) {
      const [runner, prefs] = await Promise.all([runnerViewFor(user.id), getPersonalHarnessPrefs(user.id)]);
      const raw = runner.capabilities?.models?.[harnessId] ?? [];
      const disallowApi = HARNESS_META[harnessId]?.authType === "dual" && prefs[harnessId]?.allowApi === false;
      const models = disallowApi ? raw.filter((m) => !m.slug.startsWith("endpoint-")) : raw;
      const commands = commandsForHarness(harnessId, [
        ...(runner.capabilities?.commands?.[harnessId] ?? []),
        ...getRuntimeDiscoveredCommands(harnessId),
      ]);
      return Response.json({ models, commands, stale: models.length === 0 });
    }
    const models = (await listComposerModels([harnessId], await modelAccessFor(user.id, harnessId)))[harnessId] ?? [];
    const commands = discoverHarnessCommands(harnessId);
    return Response.json({ models, commands, stale: !models.length || harnessModelListStale(harnessId) });
  } catch (error) {
    return Response.json({ error: "Could not load Agent options" }, { status: error instanceof TacosError ? error.status : 500 });
  }
}
