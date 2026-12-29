// Shared value types only; importing this module never loads the database.
export const PROJECT_PHASES = { planned: "Todo", active: "In Progress", done: "Completed", paused: "Paused" } as const;
export const PROJECT_URGENCIES = { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" } as const;
export const PROJECT_HEALTH = { on_track: "On track", at_risk: "At risk", off_track: "Off track" } as const;
export type ProjectHealth = keyof typeof PROJECT_HEALTH;
export type ProjectProperties = {
  status: keyof typeof PROJECT_PHASES | null;
  priority: keyof typeof PROJECT_URGENCIES | null;
  targetDate: string | null;
  mcpAutoApproveIssues?: boolean;
};
export type ProjectUpdate = {
  id: string; health: ProjectHealth; body: string; createdAt: string;
  authorId: string; name: string | null; avatar: string | null;
};
export const EMPTY_PROJECT_PROPERTIES: ProjectProperties = { status: null, priority: null, targetDate: null };

export const PROJECT_COVER_PRESETS = {
  "autumn-garden": { label: "Autumn garden", background: "url(/project-covers/autumn-garden.jpg) center 55% / cover no-repeat" },
  ocean: { label: "Ocean", background: "radial-gradient(ellipse at 18% 0%, #c5edf1, transparent 52%), linear-gradient(125deg, #104b78, #237a91 55%, #57c4bd)" },
  dusk: { label: "Dusk", background: "radial-gradient(ellipse at 77% 90%, #ffc2a5, transparent 60%), linear-gradient(120deg, #262c56, #835c95 60%, #d88f9e)" },
  forest: { label: "Forest", background: "radial-gradient(ellipse at 10% 100%, #b1ca85, transparent 56%), linear-gradient(110deg, #315a47, #437c65 64%, #91ad88)" },
  slate: { label: "Slate", background: "radial-gradient(ellipse at 80% 100%, #a8c0d4, transparent 65%), linear-gradient(120deg, #232e42, #52667c 68%, #8ca6bd)" },
} as const;
export type ProjectCoverPreset = keyof typeof PROJECT_COVER_PRESETS;
export type ProjectCover = { preset: ProjectCoverPreset | null; version: string };
export const PROJECT_COVER_MAX_BYTES = 4 * 1024 * 1024;
