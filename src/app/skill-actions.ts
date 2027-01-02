"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { isServerMode } from "@/lib/server-mode";
import { invalidateLocalSkillsCache, listLocalSkills } from "@/lib/cli-agents";
import {
  createSkill,
  deleteSkill,
  getSkill,
  setLocalSkillPinned,
  setSkillOnAgent,
  updateSkill,
  upsertWorkspaceSkill,
  type SkillFile,
} from "@/lib/org/skills";
import { runSkillOpOnRunner } from "@/lib/runner/hub";
import {
  installExternalSkillToLocal,
  readLocalSkillFolder,
  shortenHomePath,
  writeLocalSkillFolder,
  type SkippedSkillFile,
} from "@/lib/skill-files";
import { ensurePersonalAgent } from "@/lib/workspace-agents";
import { TacosError } from "@/lib/tacos-error";
import { getDb } from "@/db/client";
import type { ActionResult } from "./actions";

/**
 * Workspace & personal local skills actions (Settings › My agent › Skills and Team › Skills).
 * Anyone in the workspace can add or share a skill; only its creator or an admin edits/deletes it;
 * only an agent's manager (or an admin) mounts it.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

function refresh(workspaceId: string) {
  revalidatePath(`/${workspaceId}/team`, "layout");
  revalidatePath(`/${workspaceId}/settings`, "page");
  revalidatePath(`/${workspaceId}/agent`, "page");
}

export type SkillDraft = { name: string; description: string; files: SkillFile[]; note?: string };
export type SharePreview = {
  slug: string;
  name: string;
  description: string;
  files: string[];
  skipped: SkippedSkillFile[];
};

export async function createSkillAction(workspaceId: string, draft: SkillDraft, mountOn: string[]): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const skill = createSkill(workspaceId, user.id, draft, mountOn);
    refresh(workspaceId);
    return { id: skill.id };
  });
}

export async function updateSkillAction(workspaceId: string, skillId: string, draft: SkillDraft): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    updateSkill(workspaceId, user.id, skillId, draft);
    refresh(workspaceId);
    return null;
  });
}

export async function deleteSkillAction(workspaceId: string, skillId: string): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    deleteSkill(workspaceId, user.id, skillId);
    refresh(workspaceId);
    return null;
  });
}

/** The skill page's switch: on mounts it (or turns the mount back on); off turns the mount off. */
export async function setSkillOnAgentAction(workspaceId: string, skillId: string, agentId: string, on: boolean): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    setSkillOnAgent(workspaceId, user.id, agentId, skillId, on);
    refresh(workspaceId);
    return null;
  });
}

/** Pin or unpin a local machine skill as "Always on" for this user's My agent in this workspace. */
export async function toggleLocalSkillPinAction(
  workspaceId: string,
  slug: string,
  enabled: boolean
): Promise<ActionResult<{ pinned: boolean }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    setLocalSkillPinned(workspaceId, user.id, slug, enabled);
    refresh(workspaceId);
    return { pinned: enabled };
  });
}

/**
 * Single authoritative "Always on" toggle for a skill across My agent & Team › Skills.
 * Keeps personal_local_skills and My agent's agent_skills mount in sync so a shared skill never shows conflicting states.
 */
export async function toggleUnifiedSkillPinAction(
  workspaceId: string,
  input: { localSlug?: string | null; teamSkillId?: string | null },
  enabled: boolean
): Promise<ActionResult<{ pinned: boolean }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    if (input.localSlug) {
      setLocalSkillPinned(workspaceId, user.id, input.localSlug, enabled);
    }
    if (input.teamSkillId) {
      const mine = await ensurePersonalAgent(workspaceId, user.id);
      if (enabled) {
        setSkillOnAgent(workspaceId, user.id, mine.id, input.teamSkillId, true);
      } else {
        const mounted = getDb()
          .$client.prepare("SELECT 1 FROM agent_skills WHERE agent_id = ? AND skill_id = ?")
          .get(mine.id, input.teamSkillId);
        if (mounted) {
          setSkillOnAgent(workspaceId, user.id, mine.id, input.teamSkillId, false);
        }
      }
    }
    refresh(workspaceId);
    return { pinned: enabled };
  });
}

/** Rescan local skill folders (~/.agents/skills, ~/.claude/skills, ~/.codex/skills) on this computer (or connected runner). */
export async function refreshMachineSkillsAction(workspaceId: string): Promise<ActionResult<{ count: number }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    if (isServerMode()) {
      const res = await runSkillOpOnRunner<{ count: number }>(workspaceId, user.id, { kind: "skill-op", op: "refresh" });
      if (!res.ok) throw new TacosError(res.error, 400);
      refresh(workspaceId);
      return { count: res.data?.count ?? 0 };
    }
    invalidateLocalSkillsCache();
    const list = await listLocalSkills({ force: true });
    refresh(workspaceId);
    return { count: list.length };
  });
}

async function readFolderForViewer(
  workspaceId: string,
  userId: string,
  skillName: string
): Promise<{ slug: string; name: string; description: string; files: SkillFile[]; skipped: SkippedSkillFile[] }> {
  if (isServerMode()) {
    const res = await runSkillOpOnRunner<{
      slug: string;
      name: string;
      description: string;
      files: SkillFile[];
      skipped?: SkippedSkillFile[];
    }>(workspaceId, userId, { kind: "skill-op", op: "read", name: skillName });
    if (!res.ok || !res.data) {
      throw new TacosError(res.ok ? "Could not read this local skill on your computer" : res.error, 400);
    }
    return { ...res.data, skipped: res.data.skipped ?? [] };
  }
  const folder = readLocalSkillFolder(skillName);
  if (!folder) {
    throw new TacosError("Could not read this local skill on this computer", 404);
  }
  return folder;
}

/** Inspect safe files and automatically skipped private/.gitignore files before sharing a local skill. */
export async function previewShareMachineSkillAction(
  workspaceId: string,
  skillName: string
): Promise<ActionResult<SharePreview>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const folder = await readFolderForViewer(workspaceId, user.id, skillName);
    return {
      slug: folder.slug,
      name: folder.name,
      description: folder.description.slice(0, 280),
      files: folder.files.map((f) => f.path),
      skipped: folder.skipped,
    };
  });
}

/** Share a local machine skill folder into the workspace Team › Skills library (honors .gitignore & private file guards; never silently pins). */
export async function shareMachineSkillAction(workspaceId: string, skillName: string): Promise<ActionResult<{ id: string; skippedCount: number }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const folder = await readFolderForViewer(workspaceId, user.id, skillName);
    const created = upsertWorkspaceSkill(
      workspaceId,
      user.id,
      {
        name: folder.name,
        slug: folder.slug,
        description: folder.description.slice(0, 280),
        files: folder.files,
      },
      []
    );
    refresh(workspaceId);
    return { id: created.id, skippedCount: folder.skipped.length };
  });
}

/** Install a workspace Team skill onto the viewer's own computer (~/.agents/skills/<slug>/). */
export async function installTeamSkillLocallyAction(
  workspaceId: string,
  skillId: string
): Promise<ActionResult<{ slug: string; path: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const skill = getSkill(workspaceId, user.id, skillId);
    if (isServerMode()) {
      const res = await runSkillOpOnRunner<{ slug: string; path: string }>(workspaceId, user.id, {
        kind: "skill-op",
        op: "write",
        slug: skill.slug,
        name: skill.name,
        description: skill.description,
        files: skill.files,
      });
      if (!res.ok || !res.data) {
        throw new TacosError(res.ok ? "Could not install this skill on your computer" : res.error, 400);
      }
      refresh(workspaceId);
      return { slug: res.data.slug, path: res.data.path };
    }
    const written = writeLocalSkillFolder({
      name: skill.name,
      slug: skill.slug,
      description: skill.description,
      files: skill.files,
    });
    invalidateLocalSkillsCache();
    refresh(workspaceId);
    return { slug: written.slug, path: shortenHomePath(written.path) };
  });
}

/** Install an external SKILL.md (https URL or GitHub owner/repo[@skill]) onto the viewer's computer. */
export async function installExternalSkillAction(
  workspaceId: string,
  source: string,
  shareToTeam = false
): Promise<ActionResult<{ slug: string; name: string; path: string; teamSkillId: string | null }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const cleanSource = source.trim();
    if (!cleanSource) throw new TacosError("Enter a SKILL.md URL or GitHub owner/repo", 400);
    let slug = "";
    let name = "";
    let description = "";
    let localPath = "";
    let files: SkillFile[] | null = null;
    if (isServerMode()) {
      const res = await runSkillOpOnRunner<{ slug: string; name: string; description: string; path: string }>(
        workspaceId,
        user.id,
        { kind: "skill-op", op: "install", source: cleanSource }
      );
      if (!res.ok || !res.data) {
        throw new TacosError(res.ok ? "Could not install skill from that source" : res.error, 400);
      }
      slug = res.data.slug;
      name = res.data.name;
      description = res.data.description;
      localPath = res.data.path;
      if (shareToTeam) {
        const readRes = await runSkillOpOnRunner<{ files: SkillFile[] }>(workspaceId, user.id, {
          kind: "skill-op",
          op: "read",
          name: slug,
        });
        if (readRes.ok && readRes.data?.files) files = readRes.data.files;
      }
    } else {
      const installed = await installExternalSkillToLocal({ source: cleanSource });
      invalidateLocalSkillsCache();
      slug = installed.slug;
      name = installed.name;
      description = installed.description;
      localPath = shortenHomePath(installed.path);
      files = installed.files;
    }
    let teamSkillId: string | null = null;
    if (shareToTeam && files?.length) {
      const mine = await ensurePersonalAgent(workspaceId, user.id);
      const saved = upsertWorkspaceSkill(
        workspaceId,
        user.id,
        { name, slug, description: description.slice(0, 280), files },
        [mine.id]
      );
      teamSkillId = saved.id;
    }
    refresh(workspaceId);
    return { slug, name, path: localPath, teamSkillId };
  });
}
