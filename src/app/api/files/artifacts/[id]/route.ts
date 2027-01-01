import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { artifacts } from "@/db/schema";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { getProject } from "@/lib/issues";
import {
  artifactsDiskDir,
  deleteProjectArtifact,
  getWorkspaceStorageConfig,
  presignS3Url,
} from "@/lib/artifacts";
import { TacosError } from "@/lib/tacos-error";

const SAFE_INLINE_MIMES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/csv",
  "text/tab-separated-values",
  "application/json",
]);

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in required" }, { status: 401 });
  const { id } = await context.params;
  const row = getDb().select().from(artifacts).where(eq(artifacts.id, id)).get();
  if (!row) return Response.json({ error: "Artifact not found" }, { status: 404 });

  try {
    await requireWorkspace(row.workspaceId);
  } catch {
    return Response.json({ error: "Artifact not found" }, { status: 404 });
  }

  const project = await getProject(row.workspaceId, row.projectId, user.id);
  if (!project) return Response.json({ error: "Artifact not found" }, { status: 404 });

  if (row.storageBackend === "s3") {
    const cfg = getWorkspaceStorageConfig(row.workspaceId);
    if (cfg.provider !== "s3" || !cfg.endpoint || !cfg.bucket) {
      return Response.json({ error: "S3 storage is not configured" }, { status: 503 });
    }
    const url = presignS3Url({ config: cfg, method: "GET", key: row.storageKey, expiresSeconds: 300 });
    return Response.redirect(url, 302);
  }

  const filePath =
    row.storageBackend === "local_ref"
      ? row.storageKey
      : path.join(artifactsDiskDir(), row.storageKey);
  if (!fs.existsSync(filePath)) {
    return Response.json({ error: "Artifact file missing on disk" }, { status: 404 });
  }
  const bytes = fs.readFileSync(filePath);
  const baseName = path.basename(row.name);
  const asciiFallback = baseName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\\r\n]/g, "_");
  const encodedName = encodeURIComponent(baseName);
  const mime = (row.mime || "application/octet-stream").split(";")[0].trim().toLowerCase();
  const wantsInline = new URL(req.url).searchParams.get("inline") === "1";
  const disposition = wantsInline && SAFE_INLINE_MIMES.has(mime) ? "inline" : "attachment";

  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": row.mime || "application/octet-stream",
      "Content-Disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser();
    if (!user) return Response.json({ error: "Sign in required" }, { status: 401 });
    const { id } = await context.params;
    const row = getDb().select().from(artifacts).where(eq(artifacts.id, id)).get();
    if (!row) return Response.json({ error: "Artifact not found" }, { status: 404 });

    await requireWorkspace(row.workspaceId);
    const deleted = await deleteProjectArtifact(row.workspaceId, row.projectId, id, user.id);
    if (!deleted) return Response.json({ error: "Artifact not found" }, { status: 404 });
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof TacosError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "Could not delete file" },
      { status: 500 }
    );
  }
}
