"use server";
import { requireWorkspace } from "@/lib/auth";
import { resetTaskViewOverride, saveTaskViewDefinition } from "@/lib/task-views";
import type { ActionResult } from "./actions";

async function run<T>(work: () => T | Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await work() };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not save. Retry.",
    };
  }
}

export async function saveTaskViewDefinitionAction(ws: string, id: string, definition: unknown) {
  return run(async () => {
    const { user } = await requireWorkspace(ws);
    return saveTaskViewDefinition(ws, user.id, id, definition);
  });
}

export async function resetTaskViewOverrideAction(ws: string, id: string) {
  return run(async () => {
    const { user } = await requireWorkspace(ws);
    return resetTaskViewOverride(ws, user.id, id);
  });
}
