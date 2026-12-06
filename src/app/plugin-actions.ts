"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { installPlugin, removePlugin, setWorkspacePlugin } from "@/lib/plugins";
import type { ActionResult } from "./actions";

/**
 * Settings › Plugins (design-final-20261204 p24). Anyone installs or removes a plugin for
 * themselves; only the workspace owner or a co-admin turns a workspace plugin on or off.
 * src/lib/plugins.ts enforces both.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

// The sidebar's Plugins group and every plugin page hang off the workspace layout.
function refresh(workspaceId: string) {
  revalidatePath(`/${workspaceId}`, "layout");
}

export async function installPluginAction(workspaceId: string, plugin: string): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    installPlugin(workspaceId, user.id, plugin);
    refresh(workspaceId);
    return null;
  });
}

export async function removePluginAction(workspaceId: string, plugin: string, deleteData: boolean): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    removePlugin(workspaceId, user.id, plugin, { deleteData });
    refresh(workspaceId);
    return null;
  });
}

export async function setWorkspacePluginAction(workspaceId: string, plugin: string, on: boolean): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    setWorkspacePlugin(workspaceId, user.id, plugin, on);
    refresh(workspaceId);
    return null;
  });
}
