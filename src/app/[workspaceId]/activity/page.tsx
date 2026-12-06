import { redirect } from "next/navigation";

// Activity lives on the Team page now (design-final-20261204 p11); old links keep their filters.
export default async function ActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceId } = await params;
  const query = await searchParams;
  const next = new URLSearchParams({ tab: "activity" });
  for (const key of ["kind", "type", "project", "person", "scope"]) {
    const value = query[key];
    if (typeof value === "string" && value) next.set(key, value);
  }
  redirect(`/${workspaceId}/team?${next.toString()}`);
}
