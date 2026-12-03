/** A native conversation is reusable only when this server observed its last successful turn. */
type Continuity = {
  nativeId: string;
  scope: string;
  through: string;
  contextDigest: string;
};

// No database migration. After a restart or eviction, rebuild once from TaCos history.
const state = globalThis as typeof globalThis & { __tacosCodexContinuity?: Map<string, Continuity> };
const checkpoints = (state.__tacosCodexContinuity ??= new Map());
const MAX_CHECKPOINTS = 512;

export function rememberCodexTurn(threadId: string, checkpoint: Continuity): void {
  checkpoints.delete(threadId);
  checkpoints.set(threadId, checkpoint);
  if (checkpoints.size > MAX_CHECKPOINTS) {
    const oldest = checkpoints.keys().next().value;
    if (oldest !== undefined) checkpoints.delete(oldest);
  }
}

export function takeCodexCheckpoint(
  threadId: string,
  nativeId: string | null,
  scope: string,
  through: string | null
): Continuity | null {
  const checkpoint = checkpoints.get(threadId);
  // An interrupted/unrecorded turn leaves no proof of continuity for its successor.
  checkpoints.delete(threadId);
  return checkpoint?.nativeId === nativeId && checkpoint.scope === scope && checkpoint.through === through
    ? checkpoint
    : null;
}
