import { Server, type Hocuspocus } from "@hocuspocus/server";
import { getSchema, type AnyExtension } from "@tiptap/core";
import { Node as PmNode } from "@tiptap/pm/model";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { and, eq, isNull } from "drizzle-orm";
import * as Y from "yjs";
import { getDb } from "@/db/client";
import { pageCollab, pages, workspaceMembers, workspaces } from "@/db/schema";
import { documentMarkdown, markdownToDocument } from "@/lib/editor/document-markdown";
import { documentExtensions } from "@/lib/editor/extensions";
import { getPage, MAX_DOC_CHARS, requirePageLevel, updatePage } from "@/lib/pages";
import { TacosError } from "@/lib/tacos-error";
import { setCollabLive } from "./live";
import { readCollabToken } from "./token";

// Realtime documents, on the team server only. The stored Markdown stays what everything else
// reads: this socket keeps it current, and takes in text written some other way.
const FIELD = "default";
const STORE_AFTER_MS = 2000;
const STORE_AT_MOST_MS = 10_000;
const MAX_COLLAB_PAYLOAD_BYTES = 2 * 1024 * 1024;
const MAX_COLLAB_STATE_BYTES = 8 * 1024 * 1024;

type Context = { workspaceId: string; userId: string };

const manager = documentMarkdown();
const schema = getSchema(documentExtensions() as AnyExtension[]);

function toMarkdown(doc: Y.Doc): string {
  return manager.serialize(yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema).toJSON());
}

// Applied to the existing history, so a client that still holds the old text merges cleanly.
function writeText(doc: Y.Doc, markdown: string): void {
  const node = PmNode.fromJSON(schema, markdownToDocument(manager, markdown));
  doc.transact(() => {
    updateYFragment(doc, doc.getXmlFragment(FIELD), node, { mapping: new Map(), isOMark: new Map() });
  }, "tacos-text");
}

// The same text as the document would serialize it, without touching the document.
function readBack(markdown: string): string {
  const doc = new Y.Doc();
  writeText(doc, markdown);
  const text = toMarkdown(doc);
  doc.destroy();
  return text;
}

async function saveState(pageId: string, update: Uint8Array, revision: number): Promise<void> {
  const state = Buffer.from(update);
  await getDb()
    .insert(pageCollab)
    .values({ pageId, state, revision, updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: pageCollab.pageId, set: { state, revision, updatedAt: new Date().toISOString() } });
}

export function collabPort(): number {
  return Number(process.env.TACOS_COLLAB_PORT) || Number(process.env.PORT || 3000) + 1;
}

export async function startCollabServer(port = collabPort()): Promise<{ stop: () => Promise<void>; hocuspocus: Hocuspocus }> {
  // What the document's text was when it last matched the page, whoever wrote it. Text that
  // only differs by how Markdown reads back is not an edit.
  const settled = new Map<string, string>();
  // Who to write the text as. Hocuspocus reports only the latest change, and an outside write has
  // no person on it: going by that would drop typing that was still waiting to store.
  const editors = new Map<string, Context[]>();

  function activeMember(workspaceId: string, userId: string): boolean {
    const [member] = getDb()
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId), isNull(workspaces.deletedAt)))
      .limit(1)
      .all();
    return Boolean(member);
  }

  async function persistDocument(documentName: string, document: Y.Doc): Promise<void> {
    const recent = editors.get(documentName);
    if (!recent || recent.length === 0) return;
    const state = Y.encodeStateAsUpdate(document);
    if (state.byteLength > MAX_COLLAB_STATE_BYTES) return;
    const text = toMarkdown(document);
    if (text.length > MAX_DOC_CHARS) return;

    const rawPage = getDb()
      .select({ workspaceId: pages.workspaceId, deletedAt: pages.deletedAt })
      .from(pages)
      .where(eq(pages.id, documentName))
      .get();
    if (!rawPage) return;
    // In the Trash: preserve state for restore without overwriting page content.
    if (rawPage.deletedAt) {
      await getDb()
        .update(pageCollab)
        .set({ state: Buffer.from(state), updatedAt: new Date().toISOString() })
        .where(eq(pageCollab.pageId, documentName));
      return;
    }

    // Verify every unpersisted editor since the last flush still has edit access;
    // never persist a revoked user's unverified delta under another user's identity.
    let chosen: { workspaceId: string; userId: string; page: NonNullable<Awaited<ReturnType<typeof getPage>>> } | null = null;
    for (let i = 0; i < recent.length; i += 1) {
      const ctx = recent[i];
      if (!activeMember(ctx.workspaceId, ctx.userId)) return;
      const page = await getPage(ctx.workspaceId, documentName, ctx.userId);
      if (!page) return;
      const canEdit = await requirePageLevel(page, ctx.userId, "edit").then(() => true, () => false);
      if (!canEdit) return;
      chosen = { workspaceId: ctx.workspaceId, userId: ctx.userId, page };
    }
    if (!chosen) return;

    let revision = chosen.page.revision;
    try {
      if (text !== chosen.page.doc && text !== settled.get(documentName)) {
        const written = await updatePage(
          chosen.workspaceId,
          documentName,
          chosen.userId,
          { doc: text, baseRevision: chosen.page.revision },
          { fromCollab: true }
        );
        revision = written.revision;
        settled.set(documentName, text);
      }
    } catch (err) {
      // Do NOT persist rejected Yjs state; swallow expected TacosError so Hocuspocus can unload cleanly.
      if (err instanceof TacosError && (err.status === 400 || err.status === 403 || err.status === 404 || err.status === 409)) {
        return;
      }
      throw err;
    }
    await saveState(documentName, state, revision);
    editors.delete(documentName);
  }

  const server = new Server<Context>({
    port,
    address: "127.0.0.1",
    quiet: true,
    debounce: STORE_AFTER_MS,
    maxDebounce: STORE_AT_MOST_MS,
    websocketOptions: { maxPayload: MAX_COLLAB_PAYLOAD_BYTES },

    async onAuthenticate({ token, documentName, connectionConfig }) {
      const claim = readCollabToken(token);
      if (!claim || claim.pageId !== documentName) throw new Error("Not allowed");
      // Someone removed or workspace deleted since token issuance does not get back in.
      if (!activeMember(claim.workspaceId, claim.userId)) throw new Error("Not allowed");
      const page = await getPage(claim.workspaceId, claim.pageId, claim.userId);
      if (!page) throw new Error("Not allowed");
      const canEdit = await requirePageLevel(page, claim.userId, "edit").then(
        () => true,
        () => false
      );
      connectionConfig.readOnly = !canEdit;
      return { workspaceId: claim.workspaceId, userId: claim.userId };
    },

    async onLoadDocument({ document, documentName, context }) {
      const page = await getPage(context.workspaceId, documentName, context.userId);
      if (!page) throw new Error("Not allowed");
      const [saved] = await getDb().select().from(pageCollab).where(eq(pageCollab.pageId, documentName)).limit(1);
      if (saved) Y.applyUpdate(document, new Uint8Array(saved.state));
      if (!saved || saved.revision !== page.revision) {
        writeText(document, page.doc);
        // Saved before anyone syncs. A client that reconnects later has to meet this same history:
        // text rebuilt a second time would merge in beside its copy and show up twice.
        await saveState(documentName, Y.encodeStateAsUpdate(document), page.revision);
      }
      settled.set(documentName, readBack(page.doc));
      return document;
    },

    async onChange({ documentName, context }) {
      if (context.userId) {
        const list = (editors.get(documentName) ?? []).filter((entry) => entry.userId !== context.userId || entry.workspaceId !== context.workspaceId);
        list.push(context);
        if (list.length > 20) list.shift();
        editors.set(documentName, list);
      }
    },

    async onStoreDocument({ document, documentName }) {
      await persistDocument(documentName, document);
    },

    async afterUnloadDocument({ documentName }) {
      settled.delete(documentName);
      editors.delete(documentName);
    },
  });

  await server.listen();
  const { hocuspocus } = server;

  setCollabLive({
    accessChanged(pageIds,keepUserId) {
      for(const pageId of pageIds) {
        const document=hocuspocus.documents.get(pageId);
        for(const connection of [...(document?.connections.keys()??[])]) {
          if(keepUserId&&connection.context.userId===keepUserId)continue;
          connection.close();
          connection.webSocket.close(4000,"Document access changed");
        }
        const remaining = keepUserId
          ? editors.get(pageId)?.filter((entry) => entry.userId === keepUserId)
          : undefined;
        if (remaining && remaining.length > 0) editors.set(pageId, remaining);
        else editors.delete(pageId);
      }
    },
    userRemoved(workspaceId, userId) {
      for (const [pageId, document] of hocuspocus.documents.entries()) {
        for (const connection of [...document.connections.keys()]) {
          if (connection.context.workspaceId === workspaceId && connection.context.userId === userId) {
            connection.close();
            connection.webSocket.close(4000, "Member removed from workspace");
          }
        }
        const remaining = editors.get(pageId)?.filter((entry) => !(entry.workspaceId === workspaceId && entry.userId === userId));
        if (remaining) {
          if (remaining.length) editors.set(pageId, remaining);
          else editors.delete(pageId);
        }
      }
    },
    workspaceClosed(workspaceId) {
      for (const [pageId, document] of hocuspocus.documents.entries()) {
        for (const connection of [...document.connections.keys()]) {
          if (connection.context.workspaceId === workspaceId) {
            connection.close();
            connection.webSocket.close(4000, "Workspace closed");
          }
        }
        const remaining = editors.get(pageId)?.filter((entry) => entry.workspaceId !== workspaceId);
        if (remaining) {
          if (remaining.length) editors.set(pageId, remaining);
          else editors.delete(pageId);
        }
      }
    },
    async withStored(pageId, work) {
      const document = hocuspocus.documents.get(pageId);
      if (!document) return work();
      return document.saveMutex.runExclusive(async () => {
        await persistDocument(pageId, document);
        return work();
      });
    },
    replace(pageId, markdown, revision) {
      const document = hocuspocus.documents.get(pageId);
      if (!document) return;
      void document.saveMutex.runExclusive(async () => {
        const saved = getDb().select().from(pageCollab).where(eq(pageCollab.pageId, pageId)).get();
        if (!saved) {
          writeText(document, markdown);
          settled.set(pageId, toMarkdown(document));
          await saveState(pageId, Y.encodeStateAsUpdate(document), revision);
          return;
        }
        // Whoever wrote this started from the stored page, so it is applied to the stored state and
        // merged in. Applying it to the live text would delete whatever was typed since the last store.
        const stored = new Y.Doc();
        try {
          Y.applyUpdate(stored, new Uint8Array(saved.state));
          const before = Y.encodeStateVector(stored);
          writeText(stored, markdown);
          Y.applyUpdate(document, Y.encodeStateAsUpdate(stored, before), "tacos-text");
          settled.set(pageId, toMarkdown(stored));
          await saveState(pageId, Y.encodeStateAsUpdate(stored), revision);
        } finally {
          stored.destroy();
        }
      });
    },
  });

  return {
    hocuspocus,
    stop: async () => {
      setCollabLive(undefined);
      await server.destroy();
    },
  };
}
