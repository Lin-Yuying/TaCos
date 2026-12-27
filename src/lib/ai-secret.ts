import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "@/db/client";
import { TacosError } from "./issues";

const SECRET_FILE = path.join(DATA_DIR, "ai.key");
const SECRET_LABEL = "tacos-ai-v1";

let cachedSecret: Buffer | null = null;

/** Clear the cached master key after a database/data-dir restore. */
export function resetCachedSecret(): void {
  cachedSecret = null;
}

function secret(): Buffer {
  if (cachedSecret) return cachedSecret;
  let raw = process.env.TACOS_AI_SECRET?.trim() ?? "";
  if (!raw) {
    try {
      raw = fs.readFileSync(SECRET_FILE, "utf8").trim();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
      // First AI save on this machine: atomically create the secret next to the database.
      const generated = crypto.randomBytes(32).toString("hex");
      fs.mkdirSync(DATA_DIR, { recursive: true });
      try {
        fs.writeFileSync(SECRET_FILE, `${generated}\n`, { flag: "wx", mode: 0o600 });
        raw = generated;
      } catch (writeErr) {
        if ((writeErr as NodeJS.ErrnoException).code === "EEXIST") {
          raw = fs.readFileSync(SECRET_FILE, "utf8").trim();
        } else {
          throw writeErr;
        }
      }
      try {
        fs.chmodSync(SECRET_FILE, 0o600);
      } catch {
        /* best effort on filesystems without POSIX modes */
      }
    }
  }
  if (!raw) throw new TacosError("The AI credential store is unavailable on this server");
  cachedSecret = crypto.scryptSync(raw, SECRET_LABEL, 32);
  return cachedSecret;
}

export function encryptKey(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secret(), iv, { authTagLength: 16 });
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${body.toString("base64url")}`;
}

export function decryptKey(stored: string): string | null {
  try {
    const parts = stored.split(":");
    if (parts.length !== 4) return null;
    const [version, iv, tag, body] = parts;
    if (version !== "v1" || !iv || !tag || !body) return null;
    const ivBuf = Buffer.from(iv, "base64url");
    const tagBuf = Buffer.from(tag, "base64url");
    if (ivBuf.length !== 12 || tagBuf.length !== 16) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", secret(), ivBuf, { authTagLength: 16 });
    decipher.setAuthTag(tagBuf);
    return Buffer.concat([
      decipher.update(Buffer.from(body, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
