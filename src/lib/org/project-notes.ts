import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { projectExcludedNotes } from "@/db/schema";
import { getProject } from "@/lib/issues";
import { TacosError } from "@/lib/tacos-error";

export type ProjectNoteKind = "excluded" | "decision";

export type ProjectNote = {
  id: string;
  workspaceId: string;
  projectId: string;
  kind: ProjectNoteKind;
  title: string;
  reason: string;
  sourceTask: string | null;
  createdBy: string | null;
  agentLabel: string | null;
  createdAt: string;
};

function asKind(value: unknown): ProjectNoteKind {
  return value === "decision" ? "decision" : "excluded";
}

export async function recordProjectNote(input: {
  workspaceId: string;
  projectId: string;
  viewerId?: string | null;
  kind?: string;
  title: string;
  reason?: string;
  sourceTask?: string | null;
  createdBy?: string | null;
  agentLabel?: string | null;
}): Promise<ProjectNote> {
  if (input.viewerId) {
    const proj = await getProject(input.workspaceId, input.projectId, input.viewerId);
    if (!proj) throw new TacosError("Project not found", 404);
  }
  const title = input.title.trim().slice(0, 240);
  if (!title) throw new TacosError("Note title is required", 400);
  const reason = (input.reason ?? "").trim().slice(0, 1200);
  const kind = asKind(input.kind);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  getDb()
    .insert(projectExcludedNotes)
    .values({
      id,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      kind,
      title,
      reason,
      sourceTask: input.sourceTask?.trim().slice(0, 64) || null,
      createdBy: input.createdBy ?? null,
      agentLabel: input.agentLabel ?? null,
      createdAt: now,
    })
    .run();
  return {
    id,
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    kind,
    title,
    reason,
    sourceTask: input.sourceTask?.trim().slice(0, 64) || null,
    createdBy: input.createdBy ?? null,
    agentLabel: input.agentLabel ?? null,
    createdAt: now,
  };
}

export function listProjectNotes(workspaceId: string, projectId: string, limit = 30): ProjectNote[] {
  const rows = getDb()
    .select()
    .from(projectExcludedNotes)
    .where(and(eq(projectExcludedNotes.workspaceId, workspaceId), eq(projectExcludedNotes.projectId, projectId)))
    .orderBy(desc(projectExcludedNotes.createdAt))
    .limit(Math.min(100, Math.max(1, limit)))
    .all();
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    kind: asKind(row.kind),
    title: row.title,
    reason: row.reason,
    sourceTask: row.sourceTask ?? null,
    createdBy: row.createdBy ?? null,
    agentLabel: row.agentLabel ?? null,
    createdAt: row.createdAt,
  }));
}
