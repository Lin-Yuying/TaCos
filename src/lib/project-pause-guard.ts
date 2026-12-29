import { getDb } from "@/db/client";
import { TacosError } from "@/lib/tacos-error";

export type RawProjectProps = {
  status: string | null;
  priority: string | null;
  targetDate: string | null;
  mcpAutoApproveIssues: boolean;
};

export function readRawProjectProperties(projectId: string): RawProjectProps {
  const empty: RawProjectProps = { status: null, priority: null, targetDate: null, mcpAutoApproveIssues: false };
  if (!projectId) return empty;
  try {
    const sqlite = getDb().$client;
    const exists = sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_overview_properties'")
      .get();
    if (!exists) return empty;
    const cols = sqlite.prepare("PRAGMA table_info(project_overview_properties)").all() as { name: string }[];
    const hasAuto = cols.some((c) => c.name === "mcp_auto_approve_issues");
    const row = sqlite
      .prepare(
        hasAuto
          ? "SELECT status, priority, target_date AS targetDate, mcp_auto_approve_issues AS mcpAutoApprove FROM project_overview_properties WHERE project_id = ?"
          : "SELECT status, priority, target_date AS targetDate, 0 AS mcpAutoApprove FROM project_overview_properties WHERE project_id = ?"
      )
      .get(projectId) as { status: string | null; priority: string | null; targetDate: string | null; mcpAutoApprove: number | null } | undefined;
    if (!row) return empty;
    return {
      status: row.status ?? null,
      priority: row.priority ?? null,
      targetDate: row.targetDate ?? null,
      mcpAutoApproveIssues: row.mcpAutoApprove === 1,
    };
  } catch {
    return empty;
  }
}

export function isProjectPaused(_workspaceId: string, projectId: string | null | undefined): boolean {
  if (!projectId) return false;
  return readRawProjectProperties(projectId).status === "paused";
}

export function projectMcpAutoApprove(_workspaceId: string, projectId: string | null | undefined): boolean {
  if (!projectId) return false;
  return readRawProjectProperties(projectId).mcpAutoApproveIssues;
}

/**
 * Reuses Project status === "paused" as the server-side hard write-freeze for both internal
 * Runner agents and external MCP clients. Human UI writes remain allowed so a member can resume.
 */
export function assertProjectNotPaused(workspaceId: string, projectId: string | null | undefined): void {
  if (!projectId) return;
  if (isProjectPaused(workspaceId, projectId)) {
    throw new TacosError(
      "This project is paused. Agent writes are frozen until a human resumes the project.",
      423
    );
  }
}
