import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { entityReactions, users } from "@/db/schema";
import { isAllowedReactionEmoji, type ReactionReactor, type ReactionSummary } from "@/lib/emojis";
import { TacosError } from "@/lib/tacos-error";

export type ReactionTargetType = "issue_comment" | "page_comment" | "overview_comment" | "board_message";

export type ReactionActorInput = {
  userId?: string | null;
  actorKey?: string;
  actorName?: string;
  isAgent?: boolean;
};

function resolveActor(actor: ReactionActorInput): {
  actorKey: string;
  userId: string | null;
  actorName: string;
  isAgent: number;
} {
  if (actor.isAgent || actor.actorKey?.startsWith("agent:")) {
    const label = (actor.actorName ?? "Agent").trim() || "Agent";
    const key = actor.actorKey ?? `agent:${label.toLowerCase()}`;
    return { actorKey: key, userId: actor.userId ?? null, actorName: label, isAgent: 1 };
  }
  const userId = actor.userId ?? "";
  if (!userId) throw new TacosError("Sign in to react", 401);
  let name = actor.actorName?.trim() ?? "";
  if (!name) {
    const row = getDb().select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, userId)).get();
    name = row?.displayName?.trim() || row?.username || "Member";
  }
  return { actorKey: `user:${userId}`, userId, actorName: name, isAgent: 0 };
}

export function listEntityReactionsMap(
  targetType: ReactionTargetType,
  targetIds: string[],
  viewerId?: string | null
): Map<string, ReactionSummary[]> {
  const out = new Map<string, ReactionSummary[]>();
  if (targetIds.length === 0) return out;
  const rows = getDb()
    .select({
      targetId: entityReactions.targetId,
      actorKey: entityReactions.actorKey,
      userId: entityReactions.userId,
      actorName: entityReactions.actorName,
      isAgent: entityReactions.isAgent,
      emoji: entityReactions.emoji,
      createdAt: entityReactions.createdAt,
      liveDisplayName: users.displayName,
    })
    .from(entityReactions)
    .leftJoin(users, eq(users.id, entityReactions.userId))
    .where(and(eq(entityReactions.targetType, targetType), inArray(entityReactions.targetId, targetIds)))
    .orderBy(asc(entityReactions.createdAt))
    .all();

  const grouped = new Map<string, Map<string, { mine: boolean; users: ReactionReactor[] }>>();
  for (const row of rows) {
    let byEmoji = grouped.get(row.targetId);
    if (!byEmoji) {
      byEmoji = new Map();
      grouped.set(row.targetId, byEmoji);
    }
    let entry = byEmoji.get(row.emoji);
    if (!entry) {
      entry = { mine: false, users: [] };
      byEmoji.set(row.emoji, entry);
    }
    const isAgent = row.isAgent === 1;
    const name = !isAgent && row.liveDisplayName ? row.liveDisplayName : row.actorName;
    if (viewerId && !isAgent && row.userId === viewerId) entry.mine = true;
    entry.users.push({ id: row.actorKey, name, ...(isAgent ? { isAgent: true } : {}) });
  }

  for (const [targetId, byEmoji] of grouped) {
    out.set(
      targetId,
      [...byEmoji.entries()].map(([emoji, value]) => ({
        emoji,
        count: value.users.length,
        mine: value.mine,
        users: value.users,
      }))
    );
  }
  return out;
}

export function toggleEntityReaction(input: {
  workspaceId: string;
  targetType: ReactionTargetType;
  targetId: string;
  emoji: string;
  actor: ReactionActorInput;
}): { added: boolean; reactions: ReactionSummary[] } {
  const emoji = input.emoji.trim();
  if (!isAllowedReactionEmoji(emoji)) {
    throw new TacosError("That reaction is not available", 400);
  }
  const actor = resolveActor(input.actor);
  const db = getDb();
  const existing = db
    .select({ actorKey: entityReactions.actorKey })
    .from(entityReactions)
    .where(
      and(
        eq(entityReactions.targetType, input.targetType),
        eq(entityReactions.targetId, input.targetId),
        eq(entityReactions.actorKey, actor.actorKey),
        eq(entityReactions.emoji, emoji)
      )
    )
    .get();

  let added = false;
  if (existing) {
    db.delete(entityReactions)
      .where(
        and(
          eq(entityReactions.targetType, input.targetType),
          eq(entityReactions.targetId, input.targetId),
          eq(entityReactions.actorKey, actor.actorKey),
          eq(entityReactions.emoji, emoji)
        )
      )
      .run();
  } else {
    added = true;
    db.insert(entityReactions)
      .values({
        workspaceId: input.workspaceId,
        targetType: input.targetType,
        targetId: input.targetId,
        actorKey: actor.actorKey,
        userId: actor.userId,
        actorName: actor.actorName,
        isAgent: actor.isAgent,
        emoji,
        createdAt: new Date().toISOString(),
      })
      .run();
  }
  const reactions = listEntityReactionsMap(input.targetType, [input.targetId], actor.isAgent ? null : actor.userId).get(input.targetId) ?? [];
  return { added, reactions };
}
