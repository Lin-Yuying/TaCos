import { ListSkeleton } from "@/components/ui/skeleton";
import { Suspense } from "react";
import { connection } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { getAiSettingsView, listAgentHarnessOptions } from "@/lib/ai";
import { getPersonalHarnessGate, getPersonalHarnessPrefs } from "@/lib/harness";
import { signedInHarnesses } from "@/lib/harness/gate";
import { harnessViewFor } from "@/lib/model-keys";
import { agentApiModels } from "@/lib/agent-api-config";
import { runnerViewFor } from "@/lib/runner/hub";
import { isServerMode } from "@/lib/server-mode";
import { listIssues, listProjects } from "@/lib/issues";
import { listArtifactsForProjects } from "@/lib/artifacts";
import { listPageMetadata } from "@/lib/pages";
import { listMemories } from "@/lib/org/memories";
import { listSkills } from "@/lib/org/skills";
import { listSuggestions } from "@/lib/org/proactive";
import { buildProjectBrief } from "@/lib/project-brief";
import { estimateTextTokens } from "@/lib/agent-context.shared";
import { latestUsageForThread } from "@/lib/agent-usage";
import {
  ENGINE_COOKIE,
  type AgentEngineId,
  type AgentHarnessOption,
  type CodexModel,
} from "@/lib/ai-constants";
import { codexDefaults, listLocalSkills } from "@/lib/cli-agents";
import {
  getAgentThreadPage,
  listAgentThreads,
} from "@/lib/agent-threads";
import { AgentWorkspace } from "@/components/agent-chat";
import { myAgentHeader, myAgentRowStates, myAgentThreadView } from "@/lib/org/my-agent";

export default function AgentPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <AgentContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function AgentContent({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const { workspaceId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  await requireWorkspace(workspaceId);
  const sp = await searchParams;
  if (typeof sp.settings === "string") {
    const reqSec = sp.settings.trim();
    if (reqSec === "skills") redirect(`/${workspaceId}/settings#my-agent-skills`);
    if (["instructions", "memory", "rules", "proactive"].includes(reqSec)) {
      redirect(`/${workspaceId}/settings#my-agent-${reqSec}`);
    }
    redirect(`/${workspaceId}/settings#my-agent`);
  }
  const ai = await getAiSettingsView(workspaceId);
  const gate = getPersonalHarnessGate(...(await harnessViewFor(user.id)), await getPersonalHarnessPrefs(user.id));

  const engines: AgentHarnessOption[] = await listAgentHarnessOptions(workspaceId, user.id);
  const usable = (id: string | undefined): AgentEngineId | undefined =>
    engines.find((engine) => engine.id === id && engine.available)?.id;
  const saved = (await cookies()).get(ENGINE_COOKIE)?.value;
  // design-final p04/01: a new chat starts on My agent's own harness.
  const myAgent = await myAgentHeader(workspaceId, user.id);
  // Agent reopens on the harness the user picked last. Default to Codex when it is ready.
  const settingsPreferred = ai.engine === "api" ? undefined : usable(ai.engine);
  const defaultEngine: AgentEngineId =
    usable(myAgent.engine) ?? usable(saved) ?? settingsPreferred ?? usable("codex") ?? engines[0]?.id ?? "codex";

  // On a server these belong to this person's computer, which reported them.
  const computer = isServerMode() ? (await runnerViewFor(user.id)).capabilities : undefined;
  const threadId = typeof sp.thread === "string" ? sp.thread : "";
  const [projects, threads, apiModels, active, memories, pages, workspaceIssues] = await Promise.all([
    listProjects(workspaceId, user.id),
    listAgentThreads(workspaceId, user.id),
    agentApiModels(user.id),
    threadId ? getAgentThreadPage(workspaceId, user.id, threadId).catch(() => null) : null,
    listMemories(workspaceId, user.id).catch(() => []),
    listPageMetadata(workspaceId, user.id).catch(() => []),
    listIssues(workspaceId, { viewerId: user.id, summary: true, limit: 200 }).catch(() => []),
  ]);
  const workspaceArtifacts = listArtifactsForProjects(
    workspaceId,
    projects.map((project) => project.id),
    120
  );
  const [activeProjectBriefTokens, activeLatestUsage] = active
    ? await Promise.all([
        active.projectId
          ? buildProjectBrief({ workspaceId, projectId: active.projectId, viewerId: user.id })
              .then((brief) => (brief ? estimateTextTokens(brief.text) : 0))
              .catch(() => 0)
          : Promise.resolve(0),
        latestUsageForThread(active.id).catch(() => null),
      ])
    : [0, null];
  const openSuggestions = listSuggestions(workspaceId, user.id).filter((item) => item.status === "open").slice(0, 6);
  // The viewer's own API settings are local data. Harness catalogues are fetched
  // by engine after navigation; none of their CLI probes gates reading a thread.
  const modelsByEngine: Partial<Record<AgentEngineId, CodexModel[]>> = {};
  if (engines.some((engine) => engine.id === "api")) {
    modelsByEngine.api = apiModels.map((model, index) => ({
      slug: model.id,
      label: model.label,
      description: model.description,
      defaultEffort: "",
      efforts: [],
      priority: index,
      fast: false,
    }));
  }
  // Agent opens when Settings has at least one enabled+ready engine (harness, ACP, or built-in API),
  // or when there is a chat to read.
  const ready = gate.agentAllowed || engines.some((engine) => engine.available) || threads.length > 0 || Boolean(active);
  const hasMoreThreads = threads.filter((thread) => !thread.pinnedAt).length >= 100;
  // Merge workspace team skills ahead of local machine skills so "@" and "+" offer both in server and local modes.
  // Use display name when non-ASCII so Chinese skill names autocomplete directly via @技能名.
  const rawTeamSkills = listSkills(workspaceId, user.id);
  const teamSkillItems = rawTeamSkills.map((skill) => ({
    name: /[^\x00-\x7f]/.test(skill.name) ? skill.name : skill.slug,
    path: `workspace:${skill.id}`,
    description: skill.description || skill.name,
    scope: "workspace" as const,
    managed: false,
    updatedAt: skill.updatedAt,
  }));
  const teamKeys = new Set(
    rawTeamSkills.flatMap((s) => [s.slug.toLowerCase(), s.name.toLowerCase()])
  );
  const localMachineSkills = isServerMode() ? (computer?.skills ?? []) : await listLocalSkills();
  const initialSkills = [
    ...teamSkillItems,
    ...localMachineSkills.filter((s) => !teamKeys.has(s.name.toLowerCase())),
  ];
  return (
    <AgentWorkspace
      workspaceId={workspaceId}
      viewerId={user.id}
      viewer={{ displayName: user.displayName, avatar: user.avatar }}
      ready={ready}
      engines={engines}
      notSetUp={(gate.enabledNotReady ?? []).filter((row) => !engines.some((engine) => engine.id === row.id))
        .map((row) => ({ id: row.id as AgentEngineId, label: row.label, detail: row.version, available: false, hint: row.hint }))}
      defaultEngine={defaultEngine}
      modelsByEngine={modelsByEngine}
      skills={initialSkills}
      loadLocalSkills={!isServerMode()}
      serverMode={isServerMode()}
      codexDefault={
        isServerMode()
          ? (computer?.signedIn?.includes("codex") ? (computer?.codexDefaults ?? { model: "", effort: "" }) : { model: "", effort: "" })
          : (signedInHarnesses().includes("codex") ? codexDefaults() : { model: "", effort: "" })
      }
      projects={projects.map((project) => ({
        id: project.id,
        name: project.name,
        key: project.key,
        color: project.color,
        icon: project.icon ?? null,
      }))}
      pages={pages.map((page) => ({
        id: page.id,
        title: page.title,
        projectId: page.projectId ?? null,
      }))}
      issues={workspaceIssues.map((issue) => ({
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        priority: issue.priority,
        status: issue.status,
      }))}
      artifacts={workspaceArtifacts.map((artifact) => ({
        id: artifact.id,
        name: artifact.name,
        mime: artifact.mime,
        sizeBytes: artifact.sizeBytes,
        downloadUrl: artifact.downloadUrl,
      }))}
      memories={memories.map((memory) => ({
        id: memory.id,
        kind: memory.kind,
        body: memory.body,
        status: memory.status,
        dueAt: memory.dueAt,
      }))}
      openSuggestions={openSuggestions}
      threads={threads}
      hasMoreThreads={hasMoreThreads}
      active={active}
      activeProjectBriefTokens={activeProjectBriefTokens}
      activeLatestUsage={activeLatestUsage}
      myAgent={myAgent}
      activeView={active ? myAgentThreadView(workspaceId, user.id, active.id) : null}
      startTemporary={sp.temporary === "1"}
      rowStates={myAgentRowStates(threads.map((thread) => thread.id))}
    />
  );
}
