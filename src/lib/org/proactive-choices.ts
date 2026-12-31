// Proactive mode's settings and choices (design-final p16/05), free of server imports so the
// settings dialog can use them.
export type ProactiveSettings = {
  on: boolean;
  onInbox: boolean;
  onTasks: boolean;
  onProjects: boolean;
  onPeerMessages: boolean;
  autonomousAdvance: boolean;
  perHour: number;
};
export const PROACTIVE_DEFAULTS: ProactiveSettings = {
  on: false,
  onInbox: true,
  onTasks: true,
  onProjects: true,
  onPeerMessages: true,
  autonomousAdvance: false,
  perHour: 1,
};
export const PER_HOUR_CHOICES = [1, 2, 4, 6] as const;
