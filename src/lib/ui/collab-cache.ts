import * as Y from "yjs";

import { openCacheDatabase } from "./collab-cache-management";
export type CollabCacheHandle = (() => void) & { markSynced: () => void };
/** Keep Yjs updates, rather than Markdown snapshots, so offline edits can merge. */
export async function openCollabCache(key: string, doc: Y.Doc, onError: () => void): Promise<CollabCacheHandle> {
  let release = () => {};
  if (navigator.locks) {
    await new Promise<void>((resolve, reject) => {
      void navigator.locks
        .request(key, { mode: "shared" }, () => new Promise<void>((finish) => { release = finish; resolve(); }))
        .catch(reject);
    });
  }
  let db: IDBDatabase;
  try {
    db = await openCacheDatabase(key);
  } catch (error) {
    release();
    throw error;
  }
  let count = 0;
  let bytes = 0;
  let marked = false;
  let closed = false;
  const closeNow = () => {
    if (closed) return;
    closed = true;
    doc.off("update", store);
    try { db.close(); } catch { /* ignore */ }
    release();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("updates", "readonly");
      const read = transaction.objectStore("updates").getAll();
      read.onsuccess = () => {
        count = read.result.length;
        for (const update of read.result) {
          if (!(update instanceof Uint8Array)) continue;
          bytes += update.byteLength;
          try { Y.applyUpdate(doc, update, "local-cache"); } catch { /* skip corrupt entry */ }
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    release();
    throw error;
  }
  const store = (update: Uint8Array, origin?: unknown) => {
    if (closed || origin === "local-cache") return;
    try {
      const transaction = db.transaction(["updates", "meta"], "readwrite");
      const updates = transaction.objectStore("updates");
      updates.add(update);
      marked = false;
      transaction.objectStore("meta").put({ synced: false, updatedAt: new Date().toISOString() }, "state");
      count++;
      bytes += update.byteLength;
      if (count >= 128 || bytes >= 1024 * 1024) {
        const read = updates.getAll();
        read.onsuccess = () => {
          if (closed) return;
          const merged = new Y.Doc();
          try {
            for (const entry of read.result) {
              if (entry instanceof Uint8Array) {
                try { Y.applyUpdate(merged, entry); } catch { /* skip corrupt entry */ }
              }
            }
            const checkpoint = Y.encodeStateAsUpdate(merged);
            updates.clear();
            updates.add(checkpoint);
            try { Y.applyUpdate(doc, checkpoint, "local-cache"); } catch { /* ignore */ }
          } finally {
            merged.destroy();
          }
        };
        count = 0;
        bytes = 0;
      }
      transaction.onerror = () => { if (!closed) onError(); };
      transaction.onabort = () => { if (!closed) onError(); };
    } catch {
      if (!closed) onError();
    }
  };
  doc.on("update", store);
  db.onversionchange = () => {
    closeNow();
    onError();
  };
  const close = (() => closeNow()) as CollabCacheHandle;
  close.markSynced = () => {
    if (closed || marked) return;
    marked = true;
    let acknowledged: Uint8Array;
    try {
      acknowledged = Y.encodeStateAsUpdate(doc);
    } catch {
      marked = false;
      return;
    }
    try {
      const transaction = db.transaction(["updates", "meta"], "readwrite");
      const read = transaction.objectStore("updates").getAll();
      read.onsuccess = () => {
        if (closed) return;
        const merged = new Y.Doc({ gc: false });
        try {
          Y.applyUpdate(merged, acknowledged);
          const before = Y.encodeStateAsUpdate(merged);
          for (const entry of read.result) {
            if (entry instanceof Uint8Array) {
              try { Y.applyUpdate(merged, entry); } catch { /* skip corrupt entry */ }
            }
          }
          const after = Y.encodeStateAsUpdate(merged);
          const synced = before.length === after.length && before.every((byte, index) => byte === after[index]);
          if (!synced) marked = false;
          transaction.objectStore("meta").put({ synced, updatedAt: new Date().toISOString() }, "state");
        } finally {
          merged.destroy();
        }
      };
      transaction.onerror = transaction.onabort = () => {
        marked = false;
        if (!closed) onError();
      };
    } catch {
      marked = false;
      if (!closed) onError();
    }
  };
  return close;
}
