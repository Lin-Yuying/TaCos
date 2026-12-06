/**
 * Workspace roles as the design names them (design-final README, page 14): the person who
 * created the workspace is its Owner, a member with the stored role `admin` is a Co-admin,
 * everyone else is a Member. "Workspace admin" means the Owner or a Co-admin.
 * Pure functions, so server code and client components share one rule.
 */
export type WorkspaceRole = "owner" | "co-admin" | "member";

export function workspaceRole(userId: string, storedRole: string | null | undefined, createdBy: string | null | undefined): WorkspaceRole {
  if (createdBy && userId === createdBy) return "owner";
  return storedRole === "admin" ? "co-admin" : "member";
}

export const ROLE_LABEL: Record<WorkspaceRole, "Owner" | "Co-admin" | "Member"> = {
  owner: "Owner",
  "co-admin": "Co-admin",
  member: "Member",
};

/** The Owner or a Co-admin: switches workspace plugins, picks a new manager for a shared agent. */
export function isWorkspaceAdmin(role: WorkspaceRole): boolean {
  return role !== "member";
}
