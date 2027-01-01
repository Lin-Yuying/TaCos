"use client";

type DesktopClipboardBridge = {
  writeText?: (text: string) => Promise<boolean>;
  readText?: () => Promise<string>;
  paste?: () => Promise<boolean>;
  pastePlain?: () => Promise<boolean>;
};

function desktopClipboard(): DesktopClipboardBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const bridge = (window as Window & { tacosDesktop?: { clipboard?: DesktopClipboardBridge } }).tacosDesktop;
  return bridge?.clipboard;
}

function legacyExecCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  const selection = document.getSelection();
  const savedRanges: Range[] = [];
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i++) savedRanges.push(selection.getRangeAt(i).cloneRange());
  }
  const active = document.activeElement as HTMLElement | null;
  let copied = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
    if (selection) {
      selection.removeAllRanges();
      for (const range of savedRanges) {
        try { selection.addRange(range); } catch { /* ignore stale range */ }
      }
    }
    active?.focus?.({ preventScroll: true });
  }
  return copied;
}

export async function copyText(text: string): Promise<boolean> {
  const bridge = desktopClipboard();
  if (bridge?.writeText) {
    try {
      const ok = await bridge.writeText(text);
      if (ok) return true;
    } catch {
      /* fall through to browser clipboard */
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to execCommand */
    }
  }
  return legacyExecCopy(text);
}

export async function readClipboardText(): Promise<string | null> {
  const bridge = desktopClipboard();
  if (bridge?.readText) {
    try {
      const text = await bridge.readText();
      if (typeof text === "string") return text;
    } catch {
      /* fall through */
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return null;
    }
  }
  return null;
}

export async function triggerNativePaste(plain = false): Promise<boolean> {
  const bridge = desktopClipboard();
  const fn = plain ? bridge?.pastePlain : bridge?.paste;
  if (!fn) return false;
  try {
    return Boolean(await fn());
  } catch {
    return false;
  }
}

/**
 * macOS apps like WeChat, Excel, Numbers, Word, and Feishu place a rendered preview image
 * in `clipboardData.files` alongside both `text/plain` and `text/html` when copying text
 * or spreadsheet cells. Treat that as text paste rather than hijacking it as a file upload.
 */
export function shouldTreatPasteAsFiles(data: DataTransfer | null | undefined): boolean {
  const files = data?.files;
  if (!files || files.length === 0) return false;
  const plain = data.getData("text/plain");
  const html = data.getData("text/html");
  if (plain && html && Array.from(files).every((file) => file.type.startsWith("image/"))) {
    return false;
  }
  return true;
}

let shimInstalled = false;

/**
 * On plain HTTP LAN/remote server URLs (non-secure contexts), Chromium leaves
 * `navigator.clipboard` undefined. Provide a transparent shim backed by the desktop IPC
 * bridge (when inside TaCos.app) or `execCommand("copy")` so every copy/paste action works.
 */
export function installClipboardShim() {
  if (shimInstalled || typeof window === "undefined" || typeof navigator === "undefined") return;
  shimInstalled = true;
  if (navigator.clipboard) return;
  const polyfill = {
    writeText: async (text: string) => {
      const ok = await copyText(text);
      if (!ok) throw new Error("Clipboard write failed");
    },
    readText: async () => {
      const text = await readClipboardText();
      if (text === null) throw new Error("Clipboard read unavailable");
      return text;
    },
  };
  try {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: polyfill,
    });
  } catch {
    /* read-only navigator in locked-down browsers */
  }
}
