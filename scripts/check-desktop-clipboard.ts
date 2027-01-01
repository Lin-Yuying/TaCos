import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { shouldTreatPasteAsFiles } from "../src/lib/ui/clipboard";

function fakeTransfer(opts: { plain?: string; html?: string; files?: Array<{ type: string; name: string }> }) {
  return {
    files: opts.files ?? [],
    getData(kind: string) {
      if (kind === "text/plain") return opts.plain ?? "";
      if (kind === "text/html") return opts.html ?? "";
      return "";
    },
  } as unknown as DataTransfer;
}

// 1. Rich-text copy from WeChat/Excel/Word (plain + html + preview image.png) must paste as text, not hijack as image upload.
assert.equal(
  shouldTreatPasteAsFiles(
    fakeTransfer({
      plain: "hello table",
      html: "<table><tr><td>hello table</td></tr></table>",
      files: [{ type: "image/png", name: "image.png" }],
    })
  ),
  false,
  "rich text with synthetic preview image should paste as text"
);

// 2. Pure screenshot paste (no text) must still attach as image file.
assert.equal(
  shouldTreatPasteAsFiles(
    fakeTransfer({
      plain: "",
      html: "",
      files: [{ type: "image/png", name: "screenshot.png" }],
    })
  ),
  true,
  "pure screenshot paste should attach as file"
);

// 3. Finder file copy (non-image file or no html) must still attach as file.
assert.equal(
  shouldTreatPasteAsFiles(
    fakeTransfer({
      plain: "report.pdf",
      html: "",
      files: [{ type: "application/pdf", name: "report.pdf" }],
    })
  ),
  true,
  "Finder file paste should attach as file"
);

// 4. Electron main & preload must provide native context-menu, explicit Edit menu roles, and origin-gated clipboard IPC.
const mainSrc = fs.readFileSync(path.resolve(process.cwd(), "electron/main.js"), "utf8");
const preloadSrc = fs.readFileSync(path.resolve(process.cwd(), "electron/preload.js"), "utf8");
assert(mainSrc.includes('win.webContents.on("context-menu"'), "electron/main.js must handle context-menu");
assert(mainSrc.includes('role: "paste"') && mainSrc.includes('role: "copy"') && mainSrc.includes('role: "cut"') && mainSrc.includes('role: "selectAll"'), "context/edit menu must include cut/copy/paste/selectAll roles");
assert(mainSrc.includes('ipcMain.handle("tacos:clipboard:write-text"'), "electron/main.js must expose gated clipboard write IPC");
assert(mainSrc.includes('ipcMain.handle("tacos:clipboard:read-text"'), "electron/main.js must expose gated clipboard read IPC");
assert(mainSrc.includes('ipcMain.handle("tacos:edit:paste"'), "electron/main.js must expose gated native paste IPC");
assert(preloadSrc.includes("tacos:clipboard:write-text"), "electron/preload.js must expose clipboard bridge");

console.log("check-desktop-clipboard: ALL PASS");
