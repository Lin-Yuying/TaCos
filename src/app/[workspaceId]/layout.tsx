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
  countPendingReview,
  getJoinCode,
  listFavoriteProjects,
  listMembers,
  listProjects,
} from "@/lib/issues";
import { listPersonalTaskFavorites } from "@/lib/personal-entities";
import { listFavoritePages, listPageTree } from "@/lib/pages";
import { UIProvider } from "@/components/ui-context";
import { RunnerBridge } from "@/components/runner-bridge";
import { isServerMode } from "@/lib/server-mode";
import { WorkspaceShell } from "@/components/workspace-shell";
import { NewIssueDialog } from "@/components/new-issue-dialog";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { CommandPalette } from "@/components/command-palette";
import { aiReady } from "@/lib/ai";
import { hasAgentThreads } from "@/lib/agent-threads";
import { getWorkspaceHarnessGate } from "@/lib/harness";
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
  const [
    projects,
    members,
    favorites,
    favoritePages,
    taskFavorites,
    pages,
    aiEnabled,
    joinCode,
    harnessGate,
    locale,
    hasThreads,
    openTasks,
    reviewTasks,
  ] = await Promise.all([
    listProjects(workspaceId, user.id),
    listMembers(workspaceId),
    listFavoriteProjects(workspaceId, user.id),
    listFavoritePages(workspaceId, user.id),
    listPersonalTaskFavorites(workspaceId, user.id),
    listPageTree(workspaceId, user.id),
    aiReady(workspaceId, user.id),
    getJoinCode(workspaceId),
    getWorkspaceHarnessGate(workspaceId, ...(await harnessViewFor(user.id))),
    resolveLocale(user),
    hasAgentThreads(workspaceId, user.id),
    countOpenTasks(workspaceId, user.id),
    countPendingReview(workspaceId),
  ]);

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
          joinCode={joinCode}
          agentAllowed={harnessGate.agentAllowed || hasThreads}
          openTasks={openTasks}
          reviewTasks={reviewTasks}
        >
          {children}
        </WorkspaceShell>
        <NewIssueDialog workspaceId={active.id} />
        <NewProjectDialog workspaceId={active.id} />
        <CommandPalette workspaceId={active.id} />
        {isServerMode() && <RunnerBridge userId={user.id} />}
      </UIProvider>
    </I18nProvider>
  );
}
