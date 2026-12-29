import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { artifacts } from "@/db/schema";
import { getSessionUser } from "@/lib/auth";
import { getProject } from "@/lib/issues";
import { artifactsDiskDir, getWorkspaceStorageConfig, presignS3Url } from "@/lib/artifacts";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in required" }, { status: 401 });
  const { id } = await context.params;
  const row = getDb().select().from(artifacts).where(eq(artifacts.id, id)).get();
  if (!row) return Response.json({ error: "Artifact not found" }, { status: 404 });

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
  const safeName = row.name.replace(/["\\\r\n]/g, "_");
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": row.mime || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
    },
  });
}
