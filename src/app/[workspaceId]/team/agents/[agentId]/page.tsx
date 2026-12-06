import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { ListSkeleton } from "@/components/ui/skeleton";
import { AgentPage } from "@/components/agent-page";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { agentRuns, agentSetup } from "@/lib/org/agent-page";
import { agentHistory } from "@/lib/org/agent-history";
import { isServerMode } from "@/lib/server-mode";

// A shared agent's page under Team › Shared agents (design-final-20261204 p23/02, p23/03, p23/10).
export default async function AgentRoute({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; agentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <Agent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Agent({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; agentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const { workspaceId, agentId } = await params;
  const query = await searchParams;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  await requireWorkspace(workspaceId);
  const setup = agentId ? await agentSetup(workspaceId, user.id, agentId) : null;
  // Personal agents have no page here; each one is its member's My agent.
  if (!setup || setup.agent.personal) redirect(`/${workspaceId}/team?tab=agents`);
  const { total, runs } = await agentRuns(workspaceId, user.id, agentId);
  return (
    <AgentPage
      workspaceId={workspaceId}
      viewerId={user.id}
      setup={setup}
      runs={runs}
      total={total}
      history={agentHistory(agentId)}
      tab={query.tab === "activity" ? "activity" : "runs"}
      serverMode={isServerMode()}
    />
  );
}
