import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { getDb } from "@/db/client";
import { DATA_DIR } from "./data-dir";
const dir = path.join(DATA_DIR, "key-usage");
const journal = path.join(dir, `${process.pid}-${crypto.randomUUID()}.jsonl`);
let chain = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | null = null;
const MAX_PENDING_MEMORY = 5_000;
const pendingMemory = new Map<string, ApiKeyUse>();
let dirty = false;
type Use = { id: string; at: string; ip?: string };
export type ApiKeyUse = { at: string; ip: string | null };
function decode(text: string): Use[] {
  return text.split("\n").flatMap((line) => {
    try {
      const row = JSON.parse(line) as Use;
      return typeof row.id === "string" && typeof row.at === "string" ? [row] : [];
    } catch {
      return [];
    }
  });
}
function apply(rows: Use[]) {
  const latest = new Map<string, ApiKeyUse>();
  for (const row of rows) {
    const previous = latest.get(row.id);
    if (!previous || row.at > previous.at) latest.set(row.id, { at: row.at, ip: row.ip ?? null });
    else if (row.at === previous.at && !previous.ip && row.ip) previous.ip = row.ip;
  }
  const db = getDb().$client;
  db.transaction(() => {
    const update = db.prepare(
      "UPDATE api_keys SET last_used_at=?, last_used_ip=CASE WHEN ? IS NULL THEN last_used_ip ELSE ? END WHERE id=? AND (last_used_at IS NULL OR last_used_at<=?)"
    );
    for (const [id, use] of latest) update.run(use.at, use.ip, use.ip, id, use.at);
  }).immediate();
}
function serializePending(): string {
  const lines: string[] = [];
  for (const [id, use] of pendingMemory) {
    lines.push(JSON.stringify({ id, at: use.at, ...(use.ip ? { ip: use.ip } : {}) }));
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}
export function flushApiKeyUsage(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const operation = chain.then(async () => {
    const snapshot = [...pendingMemory.entries()].map(([id, use]) => ({ id, at: use.at, ip: use.ip ?? undefined }));
    pendingMemory.clear();
    dirty = false;
    if (snapshot.length) apply(snapshot);
    await fs.mkdir(dir, { recursive: true });
    const ready = `${journal}.${crypto.randomUUID()}.ready`;
    try {
      await fs.rename(journal, ready);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const name of await fs.readdir(dir)) {
      const pid = Number(name.split("-")[0]);
      let orphan = false;
      try {
        process.kill(pid, 0);
      } catch (error) {
        orphan = (error as NodeJS.ErrnoException).code === "ESRCH";
      }
      if (!name.endsWith(".ready") && !orphan) continue;
      const file = path.join(dir, name);
      try {
        apply(decode(await fs.readFile(file, "utf8")));
        await fs.rm(file, { force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  });
  chain = operation.catch(() => {});
  return operation;
}
/** Coalesce per-key latest use in memory and atomically persist the snapshot to the journal. */
export async function recordApiKeyUsage(id: string, at: string, ip: string | null = null): Promise<void> {
  const safeIp = ip && ip.length <= 45 ? ip : null;
  const previous = pendingMemory.get(id);
  if (previous) {
    if (at > previous.at) {
      pendingMemory.delete(id);
      pendingMemory.set(id, { at, ip: safeIp });
    } else if (at === previous.at && !previous.ip && safeIp) {
      previous.ip = safeIp;
    }
  } else {
    while (pendingMemory.size >= MAX_PENDING_MEMORY) {
      const oldest = pendingMemory.keys().next().value;
      if (oldest === undefined) break;
      pendingMemory.delete(oldest);
    }
    pendingMemory.set(id, { at, ip: safeIp });
  }
  dirty = true;
  if (!timer) {
    timer = setTimeout(() => {
      void flushApiKeyUsage().catch((error) => console.error("Key usage:", error));
    }, 1000);
    timer.unref?.();
  }
  const operation = chain.then(async () => {
    if (!dirty || pendingMemory.size === 0) return;
    dirty = false;
    const payload = serializePending();
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${journal}.tmp`;
    await fs.writeFile(tmp, payload, { mode: 0o600 });
    await fs.rename(tmp, journal);
  });
  chain = operation.catch(() => {});
  try {
    await operation;
  } catch {
    apply([{ id, at, ip: safeIp ?? undefined }]);
  }
}
/** Infrequent settings reads include unflushed in-memory and journal records from every process. */
export async function pendingApiKeyUsage(): Promise<Map<string, ApiKeyUse>> {
  await chain;
  const latest = new Map<string, ApiKeyUse>();
  for (const [id, use] of pendingMemory) latest.set(id, { ...use });
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return latest;
  }
  // Rename is not a commit: retry enumeration if a flush moved an active file.
  for (let attempt = 0; attempt < 5; attempt++) {
    let moved = false;
    for (const name of names) {
      try {
        for (const row of decode(await fs.readFile(path.join(dir, name), "utf8"))) {
          const previous = latest.get(row.id);
          if (!previous || row.at > previous.at) latest.set(row.id, { at: row.at, ip: row.ip ?? null });
          else if (row.at === previous.at && !previous.ip && row.ip) previous.ip = row.ip;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") moved = true;
        else throw error;
      }
    }
    if (!moved) break;
    names = await fs.readdir(dir);
  }
  return latest;
}
