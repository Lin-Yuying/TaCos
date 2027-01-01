import path from "node:path";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { getOverviewAccess, getProject } from "@/lib/issues";
import { publishArtifact } from "@/lib/artifacts";
import { usedBytes, workspaceQuotaBytes } from "@/lib/attachments";
import { TacosError } from "@/lib/tacos-error";

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const EXT_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".zip": "application/zip",
  ".gz": "application/gzip",
};

function inferMime(fileName: string, provided: string): string {
  const clean = provided.trim();
  if (clean && clean !== "application/octet-stream") return clean;
  const ext = path.extname(fileName).toLowerCase();
  return EXT_MIME[ext] ?? "application/octet-stream";
}

function sanitizeRelativeName(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/")
    .slice(0, 180);
}

export async function POST(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return Response.json({ error: "Sign in required" }, { status: 401 });

    const form = await req.formData();
    const workspaceId = String(form.get("workspaceId") ?? "").trim();
    const projectId = String(form.get("projectId") ?? "").trim();
    const relativePath = String(form.get("relativePath") ?? "").trim();
    const file = form.get("file");

    if (!workspaceId || !projectId) {
      return Response.json({ error: "workspaceId and projectId are required" }, { status: 400 });
    }
    if (!(file instanceof File)) {
      return Response.json({ error: "File is required" }, { status: 400 });
    }
    if (file.size <= 0) {
      return Response.json({ error: "File is empty" }, { status: 400 });
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return Response.json({ error: "File exceeds 50 MB limit" }, { status: 413 });
    }

    await requireWorkspace(workspaceId);
    const project = await getProject(workspaceId, projectId, user.id);
    if (!project) {
      return Response.json({ error: "Project not found" }, { status: 404 });
    }
    const access = await getOverviewAccess(workspaceId, project.id, user.id);
    if (!access.canEdit) {
      throw new TacosError("You need edit access on this project to upload files", 403);
    }
    if ((await usedBytes(workspaceId)) + file.size > workspaceQuotaBytes()) {
      throw new TacosError("Workspace storage limit reached", 413);
    }

    const name = sanitizeRelativeName(relativePath || file.name) || "file";
    const buffer = Buffer.from(await file.arrayBuffer());
    const mime = inferMime(name, file.type || "");
    const artifact = await publishArtifact({
      workspaceId,
      projectId: project.id,
      name,
      mime,
      contentBuffer: buffer,
      createdBy: user.id,
    });

    return Response.json({ ok: true, artifact }, { status: 201 });
  } catch (err) {
    if (err instanceof TacosError) {
      return Response.json({ error: err.message, ...(err.hint ? { hint: err.hint } : {}) }, { status: err.status });
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not upload file" },
      { status: 500 }
    );
  }
}
