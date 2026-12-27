import fs from "node:fs";
import path from "node:path";
import { sniffImage } from "../image-sniff";
import type { TurnImage, TurnPrompt } from "./types";

export type TurnFile = { name: string; path: string };

// Longer text would crowd out the conversation; the model is told where the file is instead.
const TEXT_LIMIT = 200 * 1024;

export function fileName(name: string, id: string): string {
  const safe = path.basename(name).replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._]+/, "");
  if (safe) return safe;
  const safeId = path.basename(id).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "");
  return safeId || "file";
}

function readableText(bytes: Buffer): string | null {
  if (bytes.length > TEXT_LIMIT || bytes.includes(0)) return null;
  const text = bytes.toString("utf8");
  return Buffer.from(text, "utf8").equals(bytes) ? text : null;
}

/** Images go to the harness's own image input, text goes into the prompt, the rest is named. */
export function attachTurnFiles(
  harness: string,
  prompt: TurnPrompt,
  files: TurnFile[]
): { prompt: TurnPrompt; images: TurnImage[] } {
  const images: TurnImage[] = [];
  const parts: string[] = [];
  for (const file of files) {
    const label = JSON.stringify(file.name);
    const stat = fs.statSync(file.path);
    const header = Buffer.alloc(12);
    const fd = fs.openSync(file.path, "r");
    let headerLen = 0;
    try {
      headerLen = fs.readSync(fd, header, 0, 12, 0);
    } finally {
      fs.closeSync(fd);
    }
    const mime = sniffImage(header.subarray(0, headerLen));
    if (mime) {
      images.push({ name: file.name, path: file.path, mime });
      continue;
    }
    const text = stat.size <= TEXT_LIMIT ? readableText(fs.readFileSync(file.path)) : null;
    if (text !== null) {
      parts.push(`<attached-file name=${label}>\n${text}\n</attached-file>`);
    } else {
      parts.push(`The user attached ${label} at ${file.path}. It is not inlined here. Read it if you have a tool for that; otherwise tell the user you cannot.`);
    }
  }
  if (!parts.length) return { prompt, images };
  const suffix = `\n\n${parts.join("\n\n")}`;
  return {
    prompt: {
      ...prompt,
      body: prompt.body + suffix,
      ...(prompt.resumeBody === undefined ? {} : { resumeBody: prompt.resumeBody + suffix }),
    },
    images,
  };
}
