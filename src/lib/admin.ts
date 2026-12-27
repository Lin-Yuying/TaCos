import crypto from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, hashPassword, BUILT_IN_ADMIN } from "@/db/client";
import {
  apiKeys,
  automationRules,
  deviceAccounts,
  favorites,
  issueAssignees,
  issues,
  loginAttempts,
  notificationMutes,
  notificationPrefs,
  notifications,
  pageAccess,
  pageFavorites,
  personalMemories,
  projectGrants,
  projectMembers,
  retiredUsernames,
  runnerStatus,
  runnerTokens,
  sessions,
  taskViewSubscriptions,
  userModelKeys,
  users,
  watchers,
  workspaceMembers,
  workspaces,
} from "@/db/schema";
import { TacosError } from "./issues";
import { BUILTIN_AVATARS, nextFreeAvatar } from "./avatars";
import { normalizeUsername, validUsername } from "./mentions";
import { pauseAgentsManagedBy } from "@/lib/org/managers";

export type SiteMember = {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  siteRole: "admin" | "member";
  workspaceCount: number;
  lastWorkspaceId: string | null;
  createdAt: string;
};

export async function listSiteMembers(): Promise<SiteMember[]> {
  const rows = await getDb()
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
      siteRole: users.role,
      lastWorkspaceId: users.lastWorkspaceId,
      createdAt: users.createdAt,
      workspaceCount: sql<number>`(
        select count(*) from workspace_members where workspace_members.user_id = ${users.id}
      )`,
    })
    .from(users)
    .where(eq(users.kind, "person"))
    .orderBy(users.createdAt);

  return rows.map((row) => ({
    ...row,
    avatar: row.avatar ?? null,
    siteRole: row.siteRole === "admin" ? "admin" : "member",
    lastWorkspaceId: row.lastWorkspaceId ?? null,
  }));
}

export async function requireSiteMember(userId: string) {
  const [row] = await getDb()
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      siteRole: users.role,
      lastWorkspaceId: users.lastWorkspaceId,
    })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.kind, "person")))
    .limit(1);
  if (!row) throw new TacosError("Member not found", 404);
  return { ...row, siteRole: row.siteRole === "admin" ? "admin" as const : "member" as const };
}

function assertPassword(password: string) {
  if (password.length < 8) throw new TacosError("Password must be at least 8 characters");
}

export async function createSiteMember(input: {
  username: string;
  displayName: string;
  password: string;
}) {
  const username = normalizeUsername(input.username);
  if (!validUsername(username)) {
    throw new TacosError("Username must be 1-40 characters without @, [, ] or line breaks");
  }
  assertPassword(input.password);
  const displayName = input.displayName.trim() || username;

  const db = getDb();
  const taken = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1);
  const retired = await db
    .select({ username: retiredUsernames.username })
    .from(retiredUsernames)
    .where(eq(retiredUsernames.username, username))
    .limit(1);
  if (taken.length > 0 || retired.length > 0) throw new TacosError("Username is already taken", 409);

  const id = crypto.randomUUID();
  const existing = await db.select({ avatar: users.avatar }).from(users);
  await db.insert(users).values({
    id,
    username,
    displayName,
    passwordHash: hashPassword(input.password),
    // A fresh account gets an animal nobody else on this server is using yet.
    avatar: nextFreeAvatar(
      existing.map((row) => row.avatar),
      crypto.randomInt(BUILTIN_AVATARS.length)
    ),
    role: "member",
    createdAt: new Date().toISOString(),
  });
  return { id, username, displayName };
}

export async function setMemberPassword(userId: string, password: string) {
  assertPassword(password);
  const passwordHash = hashPassword(password);
  getDb().transaction((tx) => {
    const member = tx.update(users).set({ passwordHash }).where(and(eq(users.id, userId), eq(users.kind, "person")))
      .returning({ username: users.username }).get();
    if (!member) throw new TacosError("Member not found", 404);
    // Commit the credential and every auth revocation together.
    tx.delete(sessions).where(eq(sessions.userId, userId)).run();
    tx.delete(deviceAccounts).where(eq(deviceAccounts.userId, userId)).run();
    tx.delete(runnerTokens).where(eq(runnerTokens.userId, userId)).run();
    // A verified admin reset should work even if old failed attempts hit the lockout.
    tx.delete(loginAttempts).where(eq(loginAttempts.username, normalizeUsername(member.username))).run();
  }, { behavior: "immediate" });
}

export async function setMemberDisplayName(userId: string, displayName: string) {
  await requireSiteMember(userId);
  const name = displayName.trim();
  if (!name) throw new TacosError("Display name is required");
  if (name.length > 40) throw new TacosError("Display name must be 40 characters or fewer");
  await getDb().update(users).set({ displayName: name }).where(eq(users.id, userId));
}

// Reject delimiters/control characters that could confuse mailto/header parsing.
const EMAIL = /^[^\s@?&,;"'<>\\\x00-\x1f\x7f]+@[^\s@?&,;"'<>\\\x00-\x1f\x7f]+\.[^\s@?&,;"'<>\\\x00-\x1f\x7f]+$/;

/** Set or clear (empty string) the contact email in Your profile. Stored lower-case. */
export async function setMemberEmail(userId: string, email: string) {
  await requireSiteMember(userId);
  const value = email.trim().toLowerCase();
  if (value && (value.length > 254 || !EMAIL.test(value))) throw new TacosError("Enter an email like name@example.com");
  await getDb().update(users).set({ email: value || null }).where(eq(users.id, userId));
}

export async function deleteSiteMember(actorId: string, userId: string) {
  if (actorId === userId) throw new TacosError("You cannot delete your own account", 400);
  const db = getDb();

  const target = db.transaction((tx) => {
    const row = tx
      .select({ id: users.id, username: users.username, displayName: users.displayName })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.kind, "person")))
      .get();
    if (!row) throw new TacosError("Member not found", 404);
    if (row.username === BUILT_IN_ADMIN) {
      throw new TacosError("The built-in superuser cannot be deleted");
    }

    // The person who created a workspace stays its owner until someone else takes that place.
    const owned = tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.createdBy, userId))
      .all();
    for (const workspace of owned) {
      const successor = tx
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .innerJoin(users, and(eq(users.id, workspaceMembers.userId), eq(users.kind, "person")))
        .where(and(eq(workspaceMembers.workspaceId, workspace.id), ne(workspaceMembers.userId, userId)))
        .orderBy(workspaceMembers.createdAt)
        .limit(1)
        .get();
      if (successor) {
        tx.update(workspaces).set({ createdBy: successor.userId }).where(eq(workspaces.id, workspace.id)).run();
      }
    }

    // Only promote a successor when NO remaining person admin exists in that workspace.
    const adminOf = tx
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.role, "admin")))
      .all();
    for (const { workspaceId } of adminOf) {
      const existingAdmin = tx
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .innerJoin(users, and(eq(users.id, workspaceMembers.userId), eq(users.kind, "person")))
        .where(and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.role, "admin"),
          ne(workspaceMembers.userId, userId),
        ))
        .limit(1)
        .get();
      if (existingAdmin) continue;
      const successor = tx
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .innerJoin(users, and(eq(users.id, workspaceMembers.userId), eq(users.kind, "person")))
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), ne(workspaceMembers.userId, userId)))
        .orderBy(workspaceMembers.createdAt)
        .limit(1)
        .get();
      if (successor) {
        tx.update(workspaceMembers)
          .set({ role: "admin" })
          .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, successor.userId)))
          .run();
      }
    }

    // Issues survive; clear assignments, claim, and creator credit.
    tx.delete(issueAssignees).where(eq(issueAssignees.userId, userId)).run();
    tx.update(issues).set({ createdBy: null }).where(eq(issues.createdBy, userId)).run();
    tx.update(issues).set({ claimedBy: null, claimedAt: null }).where(eq(issues.claimedBy, userId)).run();
    tx.delete(sessions).where(eq(sessions.userId, userId)).run();
    tx.delete(deviceAccounts).where(eq(deviceAccounts.userId, userId)).run();
    tx.delete(runnerTokens).where(eq(runnerTokens.userId, userId)).run();
    tx.delete(runnerStatus).where(eq(runnerStatus.userId, userId)).run();
    tx.delete(userModelKeys).where(eq(userModelKeys.userId, userId)).run();
    tx.delete(personalMemories).where(eq(personalMemories.userId, userId)).run();
    tx.delete(projectMembers).where(eq(projectMembers.userId, userId)).run();
    tx.delete(projectGrants).where(eq(projectGrants.userId, userId)).run();
    tx.delete(pageAccess).where(eq(pageAccess.userId, userId)).run();
    tx.delete(watchers).where(eq(watchers.userId, userId)).run();
    tx.delete(favorites).where(eq(favorites.userId, userId)).run();
    tx.delete(pageFavorites).where(eq(pageFavorites.userId, userId)).run();
    tx.delete(notifications).where(eq(notifications.userId, userId)).run();
    tx.delete(notificationPrefs).where(eq(notificationPrefs.userId, userId)).run();
    tx.delete(notificationMutes).where(eq(notificationMutes.userId, userId)).run();
    tx.delete(taskViewSubscriptions).where(eq(taskViewSubscriptions.userId, userId)).run();
    tx.delete(automationRules).where(eq(automationRules.ownerUserId, userId)).run();
    db.$client.prepare("DELETE FROM squad_members WHERE user_id = ?").run(userId);
    tx.delete(apiKeys).where(eq(apiKeys.createdBy, userId)).run();
    tx.delete(workspaceMembers).where(eq(workspaceMembers.userId, userId)).run();
    // Before the users row goes, so the banner can still name who left.
    pauseAgentsManagedBy(db.$client, userId, null);
    tx.delete(users).where(eq(users.id, userId)).run();
    tx.insert(retiredUsernames)
      .values({ username: row.username, retiredAt: new Date().toISOString() })
      .onConflictDoNothing()
      .run();
    return row;
  }, { behavior: "immediate" });

  return { username: target.username, displayName: target.displayName };
}

export async function setSiteRole(actorId: string, userId: string, role: "admin" | "member") {
  if (role !== "admin" && role !== "member") {
    throw new TacosError("Invalid site role", 400);
  }
  const target = await requireSiteMember(userId);
  if (target.username === BUILT_IN_ADMIN && role !== "admin") {
    throw new TacosError("The built-in superuser cannot be demoted");
  }
  if (actorId === userId && role !== "admin") {
    throw new TacosError("You cannot remove your own admin access");
  }
  await getDb().update(users).set({ role }).where(and(eq(users.id, userId), eq(users.kind, "person")));
}
