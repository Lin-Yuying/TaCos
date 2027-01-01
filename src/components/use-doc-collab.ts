"use client";
import { useEffect, useState } from "react";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { openCollabCache, type CollabCacheHandle } from "@/lib/ui/collab-cache";
import { clearLegacyCollabToken } from "@/lib/ui/collab-cache-management";
import * as Y from "yjs";
import { getCollabSessionAction } from "@/app/pages-actions";
import { useUI } from "@/components/ui-context";
export type CollabPeer = { clientId: number; name: string; color: string };
export type DocCollab =
  | { status: "connecting" | "off"; error?: string }
  | { status: "live" | "reconnecting"; doc: Y.Doc; provider: HocuspocusProvider; user: { name: string; color: string }; peers: CollabPeer[]; pending: number; storageError?: string; error?: string };
function socketUrl() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const port = location.port;
  // Behind a standard-port HTTPS/HTTP reverse proxy (443/80), route realtime collab
  // through same-origin /collab instead of attempting :444/:81.
  if (!port || (scheme === "wss" && port === "443") || (scheme === "ws" && port === "80")) {
    return `${scheme}://${location.host}/collab`;
  }
  return `${scheme}://${location.hostname}:${Number(port) + 1}`;
}
export function useDocCollab(workspaceId: string, pageId: string): DocCollab {
  const { scope } = useUI();
  const [state, setState] = useState<DocCollab>({ status: "connecting" });
  useEffect(() => {
    let closed = false;
    let provider: HocuspocusProvider | null = null;
    let closeCache: CollabCacheHandle | null = null;
    let doc: Y.Doc | null = null;
    let handshake: ReturnType<typeof setTimeout> | null = null;
    let unwarn: (() => void) | null = null;
    const cacheKey = `tacos.collab.v1.${scope}.${pageId}`;
    // Drop any legacy token cached in localStorage from older releases.
    clearLegacyCollabToken(cacheKey);
    void (async () => {
      const result = await getCollabSessionAction(workspaceId, pageId).catch(() => null);
      if (closed) return;
      if (result?.ok && !result.data) {
        setState({ status: "off" });
        return;
      }
      if (!result || !result.ok) {
        // Do not fall back to unauthenticated/cached tokens on auth failure.
        setState({
          status: "connecting",
          error: result && !result.ok ? result.error || "Collaboration access denied." : "Could not connect to collaboration. Retry.",
        });
        return;
      }
      const { token, user } = result.data!;
      const currentDoc = new Y.Doc();
      doc = currentDoc;
      let storageError: string | undefined;
      let authError: string | undefined;
      const failed = () => {
        storageError = "Local storage is unavailable. Keep this page open until connected.";
        if (!closed) {
          setState((previous) => ({ ...previous, storageError }));
        }
      };
      try {
        closeCache = await openCollabCache(cacheKey, currentDoc, failed);
      } catch {
        failed();
      }
      if (closed) {
        closeCache?.();
        currentDoc.destroy();
        return;
      }
      let firstToken = true;
      const current = new HocuspocusProvider({
        url: socketUrl(),
        name: pageId,
        document: currentDoc,
        token: async () => {
          if (firstToken) {
            firstToken = false;
            return token;
          }
          const next = await getCollabSessionAction(workspaceId, pageId);
          if (next.ok && next.data) return next.data.token;
          clearLegacyCollabToken(cacheKey);
          throw new Error(next.ok ? "Collaboration disabled" : next.error || "Collaboration access expired");
        },
      });
      provider = current;
      let synced = false;
      let connected = false;
      const show = () => {
        if (closed) return;
        if (synced && connected && current.unsyncedChanges === 0) closeCache?.markSynced();
        const peers: CollabPeer[] = [...(current.awareness?.getStates().entries() ?? [])].flatMap(([clientId, value]) => {
          const peer = (value as { user?: { name?: string; color?: string } }).user;
          return clientId !== current.awareness?.clientID && peer?.name ? [{ clientId, name: peer.name, color: peer.color ?? "#888" }] : [];
        });
        if (!synced && currentDoc.getXmlFragment("default").length === 0) return;
        setState({
          status: synced && connected ? "live" : "reconnecting",
          doc: currentDoc,
          provider: current,
          user,
          peers,
          pending: current.unsyncedChanges,
          storageError,
          error: authError,
        });
      };
      handshake = setTimeout(() => {
        if (closed || synced) return;
        // Keep local/offline edits mounted instead of destroying the editor.
        if (currentDoc.getXmlFragment("default").length > 0) {
          show();
        } else {
          setState({ status: "connecting", error: "Could not connect to collaboration. Retry." });
        }
      }, 8000);
      if (!("tacosDesktop" in window)) {
        const warn = (event: BeforeUnloadEvent) => {
          if (current.unsyncedChanges > 0) {
            event.preventDefault();
            event.returnValue = "";
          }
        };
        window.addEventListener("beforeunload", warn);
        unwarn = () => window.removeEventListener("beforeunload", warn);
      }
      current.on("synced", () => {
        synced = true;
        authError = undefined;
        if (handshake) clearTimeout(handshake);
        show();
      });
      current.on("status", ({ status }: { status: string }) => {
        connected = status === "connected";
        show();
      });
      current.on("awarenessChange", show);
      current.on("unsyncedChanges", show);
      current.on("authenticationFailed", () => {
        clearLegacyCollabToken(cacheKey);
        authError = "Collaboration access expired. Reload to sign in again.";
        if (!closed) {
          if (currentDoc.getXmlFragment("default").length > 0) show();
          else setState({ status: "connecting", error: authError });
        }
      });
      show();
    })().catch(() => {
      if (!closed) setState({ status: "connecting", error: "Could not connect to collaboration. Retry." });
    });
    return () => {
      closed = true;
      if (handshake) clearTimeout(handshake);
      unwarn?.();
      provider?.destroy();
      closeCache?.();
      doc?.destroy();
      setState({ status: "connecting" });
    };
  }, [workspaceId, pageId, scope]);
  return state;
}
