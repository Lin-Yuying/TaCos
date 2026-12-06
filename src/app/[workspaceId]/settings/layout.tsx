import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { SettingsShell } from "@/components/settings-shell";

async function Shell({ params, children }: { params: Promise<{ workspaceId: string }>; children: ReactNode }) {
  await connection();
  const { workspaceId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const ws = await requireWorkspace(workspaceId);
  return (
    <SettingsShell workspaceId={workspaceId} isAdmin={ws.role === "admin" || ws.workspace.createdBy === ws.user.id}>
      {children}
    </SettingsShell>
  );
}

export default function SettingsLayout(props: { params: Promise<{ workspaceId: string }>; children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <Shell {...props} />
    </Suspense>
  );
}
