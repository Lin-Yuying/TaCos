import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { DATA_DIR, getDb } from "@/db/client";
import { artifacts, projects, users, workspaceStorageSettings } from "@/db/schema";
import { recordActivity, type ActivityActor } from "@/lib/activity";
import { getOverviewAccess, getProject, nowIso } from "@/lib/issues";
import { assertProjectNotPaused } from "@/lib/project-pause-guard";
import { isServerMode } from "@/lib/server-mode";
import { getProjectMount } from "@/runner/keys";
import { TacosError } from "@/lib/tacos-error";

export type ArtifactBackend = "local_ref" | "server_disk" | "s3";

export type ArtifactRecord = {
  id: string;
  workspaceId: string;
  projectId: string;
  issueId: string | null;
  boardMessageId: string | null;
  name: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  storageBackend: ArtifactBackend;
  storageKey: string;
  createdBy: string | null;
  agentLabel: string | null;
  createdAt: string;
  downloadUrl: string;
  deduplicated?: boolean;
};

export type WorkspaceStorageConfig = {
  provider: "disk" | "s3";
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  pathStyle: boolean;
};

const TEXT_PREVIEW_LIMIT = 64 * 1024;
const MAX_INLINE_PUBLISH_BYTES = 50 * 1024 * 1024;

export function artifactsDiskDir(): string {
  const base = process.env.TACOS_DATA_DIR || path.join(os.homedir(), ".tacos");
  const dir = path.join(base, "artifacts");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function getWorkspaceStorageConfig(workspaceId: string): WorkspaceStorageConfig {
  const row = getDb()
    .select()
    .from(workspaceStorageSettings)
    .where(eq(workspaceStorageSettings.workspaceId, workspaceId))
    .get();
  if (!row) {
    return {
      provider: "disk",
      endpoint: "",
      region: "us-east-1",
      bucket: "",
      accessKeyId: "",
      secretAccessKey: "",
      publicBaseUrl: "",
      pathStyle: true,
    };
  }
  return {
    provider: row.provider === "s3" ? "s3" : "disk",
    endpoint: row.endpoint,
    region: row.region || "us-east-1",
    bucket: row.bucket,
    accessKeyId: row.accessKeyId,
    secretAccessKey: row.secretAccessKey,
    publicBaseUrl: row.publicBaseUrl,
    pathStyle: row.pathStyle !== 0,
  };
}

export function saveWorkspaceStorageConfig(
  workspaceId: string,
  input: Partial<WorkspaceStorageConfig>
): WorkspaceStorageConfig {
  const current = getWorkspaceStorageConfig(workspaceId);
  const provider = input.provider === "s3" ? "s3" : "disk";
  const endpoint = (input.endpoint ?? current.endpoint).trim().replace(/\/+$/, "");
  const region = (input.region ?? current.region).trim() || "us-east-1";
  const bucket = (input.bucket ?? current.bucket).trim();
  const accessKeyId = (input.accessKeyId ?? current.accessKeyId).trim();
  const secretAccessKey =
    input.secretAccessKey !== undefined && input.secretAccessKey !== ""
      ? input.secretAccessKey.trim()
      : current.secretAccessKey;
  const publicBaseUrl = (input.publicBaseUrl ?? current.publicBaseUrl).trim().replace(/\/+$/, "");
  const pathStyle = input.pathStyle !== undefined ? Boolean(input.pathStyle) : current.pathStyle;

  if (provider === "s3" && (!endpoint || !bucket || !accessKeyId || !secretAccessKey)) {
    throw new TacosError("S3 storage requires endpoint, bucket, access key ID, and secret access key.", 400);
  }

  const now = nowIso();
  getDb()
    .insert(workspaceStorageSettings)
    .values({
      workspaceId,
      provider,
      endpoint,
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
      publicBaseUrl,
      pathStyle: pathStyle ? 1 : 0,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: workspaceStorageSettings.workspaceId,
      set: {
        provider,
        endpoint,
        region,
        bucket,
        accessKeyId,
        secretAccessKey,
        publicBaseUrl,
        pathStyle: pathStyle ? 1 : 0,
        updatedAt: now,
      },
    })
    .run();

  return getWorkspaceStorageConfig(workspaceId);
}

// --- Zero-dependency AWS Signature V4 presigned URL generator (S3 / OBS / OSS / MinIO) ---

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function presignS3Url(input: {
  config: WorkspaceStorageConfig;
  method: "GET" | "PUT";
  key: string;
  expiresSeconds?: number;
  now?: Date;
}): string {
  const { config, method } = input;
  const parsed = new URL(config.endpoint);
  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const expires = Math.max(60, Math.min(7 * 86400, Math.floor(input.expiresSeconds ?? 900)));
  const cleanKey = input.key.replace(/^\/+/, "");
  const encodedKey = cleanKey.split("/").map(encodeRfc3986).join("/");

  let host = parsed.host;
  let canonicalUri: string;
  if (config.pathStyle) {
    const basePath = parsed.pathname.replace(/\/+$/, "");
    canonicalUri = `${basePath}/${encodeRfc3986(config.bucket)}/${encodedKey}`;
  } else {
    host = `${config.bucket}.${parsed.host}`;
    const basePath = parsed.pathname.replace(/\/+$/, "");
    canonicalUri = `${basePath}/${encodedKey}`;
  }

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const params: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${config.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  params.sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQuery = params.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join("&");
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, config.region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  return `${parsed.protocol}//${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function toRecord(row: typeof artifacts.$inferSelect, deduplicated?: boolean): ArtifactRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    issueId: row.issueId ?? null,
    boardMessageId: row.boardMessageId ?? null,
    name: row.name,
    mime: row.mime,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    storageBackend: (row.storageBackend as ArtifactBackend) ?? "server_disk",
    storageKey: row.storageKey,
    createdBy: row.createdBy ?? null,
    agentLabel: row.agentLabel ?? null,
    createdAt: row.createdAt,
    downloadUrl: `/api/files/artifacts/${row.id}`,
    ...(deduplicated ? { deduplicated: true } : {}),
  };
}

export function listProjectArtifacts(workspaceId: string, projectId: string): ArtifactRecord[] {
  return getDb()
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.workspaceId, workspaceId), eq(artifacts.projectId, projectId)))
    .orderBy(desc(artifacts.createdAt))
    .all()
    .map((r) => toRecord(r));
}

export function listArtifactsForProjects(
  workspaceId: string,
  projectIds: string[],
  limit = 120
): ArtifactRecord[] {
  if (projectIds.length === 0) return [];
  return getDb()
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.workspaceId, workspaceId), inArray(artifacts.projectId, projectIds)))
    .orderBy(desc(artifacts.createdAt))
    .limit(Math.max(1, Math.min(300, limit)))
    .all()
    .map((r) => toRecord(r));
}

export function getArtifactRow(workspaceId: string, artifactId: string): ArtifactRecord | null {
  const row = getDb()
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.workspaceId, workspaceId), eq(artifacts.id, artifactId)))
    .get();
  return row ? toRecord(row) : null;
}

export async function publishArtifact(input: {
  workspaceId: string;
  projectId: string;
  name: string;
  mime?: string;
  contentBuffer?: Buffer;
  contentText?: string;
  contentBase64?: string;
  localPath?: string;
  issueId?: string | null;
  boardMessageId?: string | null;
  createdBy?: string | null;
  agentLabel?: string | null;
  activityActor?: ActivityActor;
}): Promise<ArtifactRecord & { uploadUrl?: string }> {
  const safeName = input.name.trim().replace(/^\/+/, "").replace(/\.\./g, "_").slice(0, 180);
  if (!safeName) throw new TacosError("Artifact name is required", 400);
  const mime = (input.mime ?? "application/octet-stream").trim() || "application/octet-stream";

  let bytes: Buffer | null = null;
  let storageBackend: ArtifactBackend = "server_disk";
  let storageKey = "";
  let sha256 = "";
  let sizeBytes = 0;

  if (input.localPath && !isServerMode()) {
    const resolved = path.resolve(input.localPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new TacosError(`Local file not found: ${input.localPath}`, 404);
    }
    const realTarget = fs.realpathSync(resolved);
    const baseName = path.basename(realTarget).toLowerCase();
    if (
      baseName.startsWith("tacos.db") ||
      baseName === ".env" ||
      baseName.startsWith(".env.") ||
      realTarget.includes(`${path.sep}.ssh${path.sep}`) ||
      realTarget.includes(`${path.sep}.gnupg${path.sep}`) ||
      realTarget.includes(`${path.sep}.aws${path.sep}`) ||
      realTarget.includes(`${path.sep}.kube${path.sep}`)
    ) {
      throw new TacosError("That local file path is not allowed to be published as an artifact", 403);
    }
    const runnerRoot = process.env.TACOS_RUNNER_DIR || path.join(os.homedir(), ".tacos");
    const allowedRoots = [
      path.join(DATA_DIR, "agent", input.workspaceId),
      path.join(DATA_DIR, "artifacts"),
      path.join(runnerRoot, "shared-agents"),
      getProjectMount(input.projectId)?.localPath ?? null,
    ]
      .filter((dir): dir is string => Boolean(dir))
      .map((dir) => {
        try {
          return fs.realpathSync(path.resolve(dir));
        } catch {
          return path.resolve(dir);
        }
      });
    const allowed = allowedRoots.some(
      (root) => realTarget === root || realTarget.startsWith(root + path.sep)
    );
    if (!allowed) {
      throw new TacosError(
        "Local artifact path must stay inside the agent workspace or mounted project folder",
        403
      );
    }
    const stat = fs.statSync(realTarget);
    sizeBytes = stat.size;
    // Hash file stream in chunks so even multi-hundred-MB local artifacts stay zero-copy!
    const hash = crypto.createHash("sha256");
    const fd = fs.openSync(realTarget, "r");
    try {
      const buf = Buffer.allocUnsafe(64 * 1024);
      let read = 0;
      while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(buf.subarray(0, read));
      }
    } finally {
      fs.closeSync(fd);
    }
    sha256 = hash.digest("hex");
    storageBackend = "local_ref";
    storageKey = realTarget;
  } else if (Buffer.isBuffer(input.contentBuffer)) {
    bytes = input.contentBuffer;
  } else if (typeof input.contentBase64 === "string") {
    bytes = Buffer.from(input.contentBase64, "base64");
  } else if (typeof input.contentText === "string") {
    bytes = Buffer.from(input.contentText, "utf8");
  } else {
    throw new TacosError("Provide contentBuffer, contentText, contentBase64, or (in local mode) localPath", 400);
  }

  if (bytes) {
    if (bytes.length > MAX_INLINE_PUBLISH_BYTES) {
      throw new TacosError("Artifact exceeds 50 MB limit", 413);
    }
    sizeBytes = bytes.length;
    sha256 = sha256Hex(bytes);
  }

  // SHA256 deduplication per project + name.
  const existing = getDb()
    .select()
    .from(artifacts)
    .where(
      and(
        eq(artifacts.workspaceId, input.workspaceId),
        eq(artifacts.projectId, input.projectId),
        eq(artifacts.sha256, sha256),
        eq(artifacts.name, safeName)
      )
    )
    .get();
  if (existing) {
    return toRecord(existing, true);
  }

  let uploadUrl: string | undefined;
  const storageCfg = getWorkspaceStorageConfig(input.workspaceId);
  if (storageBackend !== "local_ref") {
    if (isServerMode() && storageCfg.provider === "s3") {
      storageBackend = "s3";
      storageKey = `${input.workspaceId}/${input.projectId}/${sha256}/${safeName}`;
      uploadUrl = presignS3Url({ config: storageCfg, method: "PUT", key: storageKey, expiresSeconds: 900 });
      if (bytes) {
        // Upload directly when bytes were supplied inline; fall back cleanly to disk if endpoint unreachable.
        try {
          const res = await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(bytes), headers: { "Content-Type": mime } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          uploadUrl = undefined;
        } catch {
          // Keep presigned uploadUrl or store locally as fallback when offline.
          storageBackend = "server_disk";
          storageKey = sha256;
          fs.writeFileSync(path.join(artifactsDiskDir(), sha256), bytes, { mode: 0o600 });
        }
      }
    } else {
      storageBackend = "server_disk";
      storageKey = sha256;
      if (bytes) {
        const dest = path.join(artifactsDiskDir(), sha256);
        if (!fs.existsSync(dest)) fs.writeFileSync(dest, bytes, { mode: 0o600 });
      }
    }
  }

  const id = crypto.randomUUID();
  const createdAt = nowIso();
  const row = {
    id,
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    issueId: input.issueId ?? null,
    boardMessageId: input.boardMessageId ?? null,
    name: safeName,
    mime,
    sizeBytes,
    sha256,
    storageBackend,
    storageKey,
    createdBy: input.createdBy ?? null,
    agentLabel: input.agentLabel ?? null,
    createdAt,
  };
  getDb().insert(artifacts).values(row).run();
  const record = toRecord(row);
  try {
    const projectRow = getDb()
      .select({ name: projects.name, createdBy: projects.createdBy })
      .from(projects)
      .where(eq(projects.id, input.projectId))
      .get();
    let actor: ActivityActor | null = input.activityActor ?? null;
    if (!actor && input.agentLabel) {
      actor = { kind: "key", label: input.agentLabel };
    } else if (!actor && input.createdBy) {
      const u = getDb().select({ displayName: users.displayName }).from(users).where(eq(users.id, input.createdBy)).get();
      actor = { kind: "user", userId: input.createdBy, displayName: u?.displayName ?? "A member" };
    }
    if (actor) {
      await recordActivity({
        workspaceId: input.workspaceId,
        objectType: "project",
        objectId: input.projectId,
        type: "artifact_published",
        data: { title: safeName, artifactId: id, url: record.downloadUrl, projectName: projectRow?.name ?? "" },
        actor,
        projectId: input.projectId,
        ownerId: projectRow?.createdBy ?? null,
        visibility: "project",
      });
    }
  } catch {
    // Activity errors never block artifact uploads.
  }
  return { ...record, ...(uploadUrl ? { uploadUrl } : {}) };
}

export async function fetchArtifact(input: {
  workspaceId: string;
  artifactId: string;
  viewerId?: string | null;
  includeText?: boolean;
}): Promise<ArtifactRecord & { presignedUrl?: string; localPath?: string; previewText?: string | null }> {
  const record = getArtifactRow(input.workspaceId, input.artifactId);
  if (!record) throw new TacosError("Artifact not found", 404);
  if (input.viewerId) {
    const project = await getProject(input.workspaceId, record.projectId, input.viewerId);
    if (!project) throw new TacosError("Artifact not found", 404);
  }

  let presignedUrl: string | undefined;
  let localPath: string | undefined;
  let previewText: string | null = null;

  if (record.storageBackend === "s3") {
    const cfg = getWorkspaceStorageConfig(input.workspaceId);
    if (cfg.provider === "s3" && cfg.endpoint && cfg.bucket) {
      presignedUrl = presignS3Url({ config: cfg, method: "GET", key: record.storageKey, expiresSeconds: 900 });
    }
  } else {
    const diskPath =
      record.storageBackend === "local_ref"
        ? record.storageKey
        : path.join(artifactsDiskDir(), record.storageKey);
    if (!isServerMode()) localPath = diskPath;
    if (input.includeText !== false && record.sizeBytes <= TEXT_PREVIEW_LIMIT && fs.existsSync(diskPath)) {
      const buf = fs.readFileSync(diskPath);
      if (!buf.includes(0)) previewText = buf.toString("utf8");
    }
  }

  return {
    ...record,
    ...(presignedUrl ? { presignedUrl } : {}),
    ...(localPath ? { localPath } : {}),
    previewText,
  };
}

export async function deleteProjectArtifact(
  workspaceId: string,
  projectId: string,
  artifactId: string,
  userId: string,
  options?: { fromAgent?: boolean }
): Promise<boolean> {
  const project = await getProject(workspaceId, projectId, userId);
  if (!project) throw new TacosError("Project not found", 404);
  const access = await getOverviewAccess(workspaceId, project.id, userId);
  if (!access.canEdit) {
    throw new TacosError("You need edit access on this project to delete files", 403);
  }
  if (options?.fromAgent) assertProjectNotPaused(workspaceId, project.id);

  const db = getDb();
  const row = db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.workspaceId, workspaceId), eq(artifacts.projectId, project.id)))
    .get();
  if (!row) return false;

  db.delete(artifacts).where(eq(artifacts.id, artifactId)).run();
  if (row.storageBackend === "server_disk" && row.storageKey) {
    const remaining = db
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(and(eq(artifacts.storageBackend, "server_disk"), eq(artifacts.storageKey, row.storageKey)))
      .get();
    if (!remaining) {
      try {
        fs.rmSync(path.join(artifactsDiskDir(), row.storageKey), { force: true });
      } catch {
        /* ignore cleanup errors */
      }
    }
  }
  return true;
}
