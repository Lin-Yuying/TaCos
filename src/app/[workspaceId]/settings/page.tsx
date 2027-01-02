import { ListSkeleton } from "@/components/ui/skeleton";
import fs from "node:fs";
import path from "node:path";
import { isServerMode } from "@/lib/server-mode";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, listUserWorkspaces, requireWorkspace } from "@/lib/auth";
import {
  getJoinCode,
  getMembersSeeAllTasks,
  listApiKeys,
  listMembers,
  listLabelsWithCounts,
  listProjects,
} from "@/lib/issues";
import { getAiSettingsView, listAgentHarnessOptions } from "@/lib/ai";
import { getCustomHarnessBins, getHarnessAdapter, getHarnessSettingsView, getPersonalHarnessPrefs } from "@/lib/harness";
import { getModelKeysView, harnessViewFor } from "@/lib/model-keys";
import { runnerViewFor } from "@/lib/runner/hub";
import { canManagePageTemplates, listPageTemplates } from "@/lib/page-templates";
import { listAgents } from "@/lib/workspace-agents";
import { agentUsageSummary } from "@/lib/agent-usage";
import { getAutomationSettingsView } from "@/lib/automations/store";
import { getCycleSettings, listCycles, syncCycleLifecycle } from "@/lib/planning/cycles";
import { SettingsView } from "@/components/settings-view";
import { teamOverview } from "@/lib/org/team";
import { listSkills } from "@/lib/org/skills";
import { skillsList } from "@/lib/org/skill-page";
import { pluginSettingsView } from "@/lib/plugins";

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <View params={params} />
    </Suspense>
  );
}

async function View({ params }: { params: Promise<{ workspaceId: string }> }) {
  await connection();
  const { workspaceId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const ws = await requireWorkspace(workspaceId);
  const isAdmin = ws.role === "admin" || ws.workspace.createdBy === ws.user.id;
  await syncCycleLifecycle(workspaceId, { actorId: ws.user.id });
  const serverMode = isServerMode();
  const prefs = await getPersonalHarnessPrefs(ws.user.id);
  const runnerView = serverMode ? await runnerViewFor(ws.user.id) : null;
  const acpDetect = serverMode
    ? runnerView?.capabilities?.harnesses.find((entry) => entry.id === "acp") ?? null
    : getHarnessAdapter("acp")?.detect() ?? null;
  const acpStatus = {
    detect: acpDetect,
    enabled: prefs.acp?.enabled ?? true,
    customBinary: serverMode ? null : getCustomHarnessBins().acp ?? null,
    envSet: serverMode ? false : Boolean((process.env.TACOS_ACP_BIN ?? "").trim()),
  };
  const runnerStatus = serverMode
    ? {
        online: Boolean(runnerView?.online),
        lastSeenAt: runnerView?.lastSeenAt ?? null,
        platform: runnerView?.capabilities?.platform ?? null,
      }
    : null;
  const [members, projects, labels, keys, joinCode, allWorkspaces, seeAll, ai, harness, modelKeys, pageTemplates, agents, usage, automations, cycleSettings, cycles, skillsData, agentEngines] =
    await Promise.all([
      listMembers(workspaceId, ws.user.id),
      listProjects(workspaceId, user.id),
      listLabelsWithCounts(workspaceId),
      listApiKeys(workspaceId),
      isAdmin ? getJoinCode(workspaceId) : Promise.resolve(null),
      listUserWorkspaces(ws.user.id),
      getMembersSeeAllTasks(workspaceId),
      getAiSettingsView(workspaceId),
      getHarnessSettingsView(workspaceId, ...(await harnessViewFor(ws.user.id)), prefs),
      getModelKeysView(ws.user.id),
      listPageTemplates(workspaceId),
      listAgents(workspaceId, ws.user.id),
      agentUsageSummary(workspaceId, 30, ws.user.id),
      getAutomationSettingsView(workspaceId, ws.user.id),
      getCycleSettings(workspaceId),
      listCycles(workspaceId, ws.user.id),
      skillsList(workspaceId, ws.user.id),
      listAgentHarnessOptions(workspaceId, ws.user.id),
    ]);
  // Where deleting this workspace lands you: the next team you belong to, or the
  // create/join screen when it was your last one.
  const next = allWorkspaces.find((other) => other.id !== workspaceId);
  const mcpServerPath = path.join(process.cwd(), "mcp", "server.ts");
  const scopedKeys = isAdmin ? keys : keys.filter((key) => key.createdBy === ws.user.id);
  const scopedAi = isAdmin ? ai : { ...ai, proxy: "", cli: [] };
  return (
    <SettingsView
      workspace={ws.workspace}
      role={ws.role}
      currentUser={ws.user}
      members={members}
      projects={projects}
      labels={labels}
      keys={scopedKeys}
      now={new Date().toISOString()}
      joinCode={joinCode}
      membersSeeAllTasks={seeAll}
      ai={scopedAi}
      mcpServerPath={isAdmin && fs.existsSync(mcpServerPath) ? mcpServerPath : null}
      modelKeys={modelKeys}
      serverMode={serverMode}
      harness={harness}
      runnerStatus={runnerStatus}
      acpStatus={acpStatus}
      isOwner={ws.workspace.createdBy === ws.user.id}
      canTransfer={isAdmin}
      isInstanceAdmin={user.siteRole === "admin"}
      plugins={pluginSettingsView(workspaceId, ws.user.id)}
      nextWorkspaceHref={next ? `/${next.id}` : "/onboarding"}
      pageTemplates={pageTemplates}
      canManagePageTemplates={canManagePageTemplates(workspaceId, ws.user.id)}
      agents={agents}
      teamAgents={teamOverview(workspaceId, new Date(), ws.user.id).agents}
      skills={listSkills(workspaceId).map((skill) => ({ id: skill.id, name: skill.name, agentIds: skill.mounts.filter((mount) => mount.enabled).map((mount) => mount.agentId) }))}
      skillsData={skillsData}
      agentEngines={agentEngines}
      agentUsage={usage}
      automations={automations}
      cycleSettings={cycleSettings}
      cycles={cycles}
    />
  );
}
