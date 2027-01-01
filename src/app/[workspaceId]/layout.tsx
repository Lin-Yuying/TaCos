import { getDb } from "@/db/client";
import { publicEntityOrigin } from "@/lib/public-entity-origin";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import {
  getSessionUser,
  landingWorkspaceId,
  listUserWorkspaces,
  setLastWorkspace,
} from "@/lib/auth";
import {
  countOpenTasks,
  getJoinInvite,
  listFavoriteProjects,
  listMembers,
  listProjects,
} from "@/lib/issues";
import { sidebarSections } from "@/lib/org/sidebar-rows";
import { sharedAgentNames } from "@/lib/org/team";
import { skillNames } from "@/lib/org/skill-page";
import { squadNames } from "@/lib/org/squad-page";
import { pluginState } from "@/lib/plugins";
import { markSeen, onlineMembers } from "@/lib/org/presence";
import { listPersonalTaskFavorites } from "@/lib/personal-entities";
import { myAgentState, reviewRequestCount } from "@/lib/org/sidebar-counts";
import { listFavoritePages, listPageTree } from "@/lib/pages";
import { UIProvider } from "@/components/ui-context";
import { RunnerBridge } from "@/components/runner-bridge";
import { isServerMode } from "@/lib/server-mode";
import { WorkspaceShell } from "@/components/workspace-shell";
import { NewIssueDialog } from "@/components/new-issue-dialog";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { CommandPalette } from "@/components/command-palette";
import { aiReady } from "@/lib/ai";
import { resolveAgentApiEndpoints } from "@/lib/agent-api-config";
import { hasAgentThreads } from "@/lib/agent-threads";
import { getPersonalHarnessGate, getPersonalHarnessPrefs } from "@/lib/harness";
import { harnessViewFor } from "@/lib/model-keys";
import { resolveLocale } from "@/lib/locale";
import { I18nProvider } from "@/components/i18n-context";

// Auth-gated shell: every request must resolve the session before rendering.
// Blocking navigation is correct here, so opt out of instant-navigation checks.
export const instant = false;

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ workspaceId: string }>;
}) {
  await connection();
  const { workspaceId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const workspaces = await listUserWorkspaces(user.id);
  if (workspaces.length === 0) redirect("/onboarding");
  if (!workspaces.some((ws) => ws.id === workspaceId)) {
    const landing = landingWorkspaceId(user.id, workspaces, user.lastWorkspaceId);
    redirect(landing ? `/${landing}` : "/onboarding");
  }
  const active = workspaces.find((ws) => ws.id === workspaceId)!;
  // Remember the account's own place, so the next sign-in (after a switch or a logout)
  // resumes it instead of whatever workspace the list happened to put first.
  if (user.lastWorkspaceId !== active.id) {
    await setLastWorkspace(user.id, active.id);
  }
  // Server-sourced so router.refresh() after create/delete updates the sidebar list.
  const isWsAdmin = active.role === "admin" || active.createdBy === user.id;
  const [
    projects,
    members,
    favorites,
    favoritePages,
    taskFavorites,
    pages,
    aiEnabled,
    joinInvite,
    harnessGate,
    locale,
    hasThreads,
    apiEndpoints,
    openTasks,
    reviewTasks,
    agentState,
    sidebarRows,
  ] = await Promise.all([
    listProjects(workspaceId, user.id),
    listMembers(workspaceId, user.id),
    listFavoriteProjects(workspaceId, user.id),
    listFavoritePages(workspaceId, user.id),
    listPersonalTaskFavorites(workspaceId, user.id),
    listPageTree(workspaceId, user.id),
    aiReady(workspaceId, user.id),
    isWsAdmin ? getJoinInvite(workspaceId) : Promise.resolve(null),
    getPersonalHarnessGate(...(await harnessViewFor(user.id)), await getPersonalHarnessPrefs(user.id)),
    resolveLocale(user),
    hasAgentThreads(workspaceId, user.id),
    resolveAgentApiEndpoints(user.id),
    countOpenTasks(workspaceId, user.id),
    reviewRequestCount(workspaceId, user.id),
    myAgentState(workspaceId, user.id),
    sidebarSections(workspaceId, user.id),
  ]);
  markSeen(workspaceId, user.id);
  const sidebar = { ...sidebarRows, plugins: pluginState(workspaceId, user.id), online: onlineMembers(workspaceId), agents: sharedAgentNames(workspaceId), skills: skillNames(workspaceId), squads: squadNames(workspaceId) };

  const wsRow = getDb().$client
    .prepare("SELECT members_see_all_tasks AS seeAll FROM workspaces WHERE id = ?")
    .get(active.id) as { seeAll: number } | undefined;
  const membersSeeAllTasks = (wsRow?.seeAll ?? 1) === 1;
  return (
    <I18nProvider locale={locale}>
      <UIProvider key={`${user.id}.${active.id}`} userId={user.id} workspaceId={active.id} entityShareOrigin={publicEntityOrigin()} aiReady={aiEnabled} initialTaskFavorites={taskFavorites}>
        <WorkspaceShell
          workspace={{
            id: active.id,
            name: active.name,
            key: active.key,
            icon: active.icon,
            role: active.role,
            createdBy: active.createdBy,
          }}
          user={user}
          workspaces={workspaces}
          projects={projects}
          favorites={favorites}
          favoritePages={favoritePages}
          members={members}
          pages={pages}
          joinInvite={joinInvite}
          agentAllowed={harnessGate.agentAllowed || apiEndpoints.length > 0 || hasThreads}
          openTasks={openTasks}
          reviewTasks={reviewTasks}
          agentState={agentState}
          sidebar={sidebar}
        >
          {children}
        </WorkspaceShell>
        <NewIssueDialog workspaceId={active.id} />
        <NewProjectDialog workspaceId={active.id} members={members} currentUserId={user.id} membersSeeAllTasks={membersSeeAllTasks} />
        <CommandPalette workspaceId={active.id} />
        {isServerMode() && <RunnerBridge userId={user.id} />}
      </UIProvider>
    </I18nProvider>
  );
}
