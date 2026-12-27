import crypto from "node:crypto";
import { cookies, headers } from "next/headers";
import { and, asc, desc, eq, gt, isNotNull, isNull, lt } from "drizzle-orm";
import { dummyPasswordVerify, getDb, verifyPasswordAsync } from "../db/client";
import { deviceAccounts, loginAttempts, sessions, users, workspaceMembers, workspaces } from "../db/schema";
import { TacosError } from "./issues";
import { asLocale, type Locale } from "./i18n";

export const SESSION_COOKIE = "tacos_session";
const SESSION_TTL_DAYS = 30;
const VALID_DEVICE_ID = /^[0-9a-f]{32,64}$/;

export async function isSecureCookie(): Promise<boolean> {
  if (process.env.TACOS_COOKIE_SECURE === "1") return true;
  if (process.env.TACOS_COOKIE_SECURE === "0") return false;
  try {
    const hdrs = await headers();
    const proto = hdrs.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    return proto === "https";
  } catch {
    return false;
  }
}

export async function setSessionCookie(token: string) {
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: await isSecureCookie(),
    path: "/",
    maxAge: 60 * 60 * 24 * SESSION_TTL_DAYS,
  });
}

export type SessionUser = {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  email: string | null;
  // site-wide role; per-workspace roles live in workspace_members
  siteRole: "admin" | "member";
  lastWorkspaceId: string | null;
  locale: Locale | null;
};

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 5;

// Five misses inside fifteen minutes stop the next try, including a correct password.
export async function signIn(
  username: string,
  password: string,
  now: Date = new Date()
): Promise<{ id: string; lastWorkspaceId: string | null }> {
  const name = username.trim().toLowerCase();
  const db = getDb();
  const since = new Date(now.getTime() - LOGIN_WINDOW_MS).toISOString();
  const recent = await db
    .select({ id: loginAttempts.id })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.username, name), gt(loginAttempts.createdAt, since)));
  if (recent.length >= LOGIN_ATTEMPT_LIMIT) {
    throw new TacosError("Too many sign-in attempts. Try again later.", 429);
  }
  const [user] = await db.select().from(users).where(eq(users.username, name)).limit(1);
  let valid = false;
  if (!user || user.kind === "agent") {
    await dummyPasswordVerify(password);
  } else {
    valid = await verifyPasswordAsync(password, user.passwordHash);
  }
  const outcome = db.transaction((tx) => {
    const count = tx
      .select({ id: loginAttempts.id })
      .from(loginAttempts)
      .where(and(eq(loginAttempts.username, name), gt(loginAttempts.createdAt, since)))
      .all().length;
    if (count >= LOGIN_ATTEMPT_LIMIT) {
      return "limited" as const;
    }
    tx.delete(loginAttempts).where(lt(loginAttempts.createdAt, since)).run();
    if (!user || user.kind === "agent" || !valid) {
      tx.insert(loginAttempts).values({
        id: crypto.randomUUID(),
        username: name,
        createdAt: now.toISOString(),
      }).run();
      return "invalid" as const;
    }
    tx.delete(loginAttempts).where(eq(loginAttempts.username, name)).run();
    return "ok" as const;
  }, { behavior: "immediate" });
  if (outcome === "limited") {
    throw new TacosError("Too many sign-in attempts. Try again later.", 429);
  }
  if (user?.kind === "agent") {
    throw new TacosError("Agent members cannot sign in", 403);
  }
  if (outcome === "invalid" || !user) {
    throw new TacosError("Invalid username or password", 401);
  }
  return { id: user.id, lastWorkspaceId: user.lastWorkspaceId ?? null };
}

function newSession(userId: string) {
  const now = new Date();
  return {
    id: crypto.randomBytes(32).toString("hex"),
    userId,
    expiresAt: new Date(now.getTime() + SESSION_TTL_DAYS * 86_400_000).toISOString(),
    createdAt: now.toISOString(),
  };
}

export async function createSession(userId: string): Promise<string> {
  const session = newSession(userId);
  await getDb().insert(sessions).values(session);
  return session.id;
}

// Development hot reload can replace this module before an already-open DB has
// run startup migrations. Never infer credential proof from the legacy columns.
export function hasDeviceVerificationSchema(): boolean {
  return (getDb().$client.pragma("table_info(device_accounts)") as { name: string }[])
    .some(({ name }) => name === "verified_at");
}

export const DEVICE_VERIFICATION_UNAVAILABLE =
  "Account switching is temporarily unavailable until TaCos restarts.";

function deviceVerifiedCutoff(): string {
  return new Date(Date.now() - SESSION_TTL_DAYS * 86_400_000).toISOString();
}

export async function createVerifiedDeviceSession(userId: string): Promise<string | null> {
  if (!hasDeviceVerificationSchema()) return null;
  const id = await deviceId();
  if (!id) return null;
  const cutoff = deviceVerifiedCutoff();
  return getDb().transaction((tx) => {
    // Recheck under the same transaction so a link revoked while route validation
    // ran cannot mint a session. Legacy links were not necessarily password-backed.
    const eligible = tx.select({ userId: users.id }).from(deviceAccounts)
      .innerJoin(users, eq(users.id, deviceAccounts.userId))
      .where(and(
        eq(deviceAccounts.deviceId, id),
        eq(users.id, userId),
        eq(users.kind, "person"),
        isNotNull(deviceAccounts.verifiedAt),
        gt(deviceAccounts.verifiedAt, cutoff),
      )).get();
    if (!eligible) return null;
    const session = newSession(userId);
    tx.insert(sessions).values(session).run();
    return session.id;
  }, { behavior: "immediate" });
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const db = getDb();
  const [row] = await db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
      email: users.email,
      siteRole: users.role,
      lastWorkspaceId: users.lastWorkspaceId,
      locale: users.locale,
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, token), eq(users.kind, "person")))
    .limit(1);
  if (!row) return null;
  if (new Date(row.expiresAt).getTime() < Date.now()) {
    await db.delete(sessions).where(eq(sessions.id, token));
    return null;
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    avatar: row.avatar ?? null,
    email: row.email ?? null,
    siteRole: row.siteRole === "admin" ? "admin" : "member",
    lastWorkspaceId: row.lastWorkspaceId ?? null,
    locale: asLocale(row.locale),
  };
}

export async function revokeCurrentSessionToken(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return;
  await getDb().delete(sessions).where(eq(sessions.id, token));
}

export async function deleteSession(): Promise<string | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  const rawDeviceId = store.get(DEVICE_COOKIE)?.value;
  const validDeviceId = rawDeviceId && VALID_DEVICE_ID.test(rawDeviceId) ? rawDeviceId : null;
  const db = token ? getDb() : null;
  const outgoing = db?.transaction((tx) => {
    const session = tx.delete(sessions).where(eq(sessions.id, token!))
      .returning({ userId: sessions.userId }).get();
    // The expired/invalid token cannot revoke a different account's link.
    if (session && validDeviceId) {
      tx.delete(deviceAccounts)
        .where(and(eq(deviceAccounts.deviceId, validDeviceId), eq(deviceAccounts.userId, session.userId))).run();
    }
    return session?.userId ?? null;
  }) ?? null;
  store.delete(SESSION_COOKIE);
  return outgoing;
}

export const DEVICE_COOKIE = "tacos_device";
const DEVICE_TTL_SECONDS = 60 * 60 * 24 * 730;

async function deviceId(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(DEVICE_COOKIE)?.value;
  return value && VALID_DEVICE_ID.test(value) ? value : null;
}

async function ensureDeviceId(rotate = false): Promise<string> {
  const store = await cookies();
  const existing = store.get(DEVICE_COOKIE)?.value;
  if (!rotate && existing && VALID_DEVICE_ID.test(existing)) return existing;
  const id = crypto.randomBytes(32).toString("hex");
  store.set(DEVICE_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: await isSecureCookie(),
    path: "/",
    maxAge: DEVICE_TTL_SECONDS,
  });
  return id;
}

// Called only after verifying credentials or successfully registering a new account.
export async function linkVerifiedDeviceAccount(userId: string, options?: { rotate?: boolean }) {
  // Ordinary credential sign-in must still work on a hot-reloaded old process.
  // Keep it a normal session, but do not create a weaker device link.
  if (!hasDeviceVerificationSchema()) return;
  const id = await ensureDeviceId(options?.rotate === true);
  const now = new Date().toISOString();
  await getDb().insert(deviceAccounts).values({ deviceId: id, userId, createdAt: now, verifiedAt: now })
    .onConflictDoUpdate({ target: [deviceAccounts.deviceId, deviceAccounts.userId], set: { verifiedAt: now } });
}

export async function listDeviceAccounts({ verifiedOnly = false } = {}) {
  if (!hasDeviceVerificationSchema()) return [];
  const id = await deviceId();
  if (!id) return [];
  const cutoff = deviceVerifiedCutoff();
  const rows = await getDb()
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
      lastWorkspaceId: users.lastWorkspaceId,
      siteRole: users.role,
    })
    .from(deviceAccounts)
    .innerJoin(users, eq(users.id, deviceAccounts.userId))
    .where(and(
      eq(deviceAccounts.deviceId, id),
      eq(users.kind, "person"),
      verifiedOnly ? and(isNotNull(deviceAccounts.verifiedAt), gt(deviceAccounts.verifiedAt, cutoff)) : undefined,
    ))
    .orderBy(desc(deviceAccounts.verifiedAt), desc(deviceAccounts.createdAt), asc(users.id));
  return rows.map((row) => ({ ...row, siteRole: row.siteRole === "admin" ? "admin" as const : "member" as const }));
}

export async function deviceHasVerifiedAccount(userId: string): Promise<boolean> {
  if (!hasDeviceVerificationSchema()) return false;
  const id = await deviceId();
  if (!id) return false;
  const cutoff = deviceVerifiedCutoff();
  const [row] = await getDb()
    .select({ deviceId: deviceAccounts.deviceId })
    .from(deviceAccounts)
    .innerJoin(users, eq(users.id, deviceAccounts.userId))
    .where(and(
      eq(deviceAccounts.deviceId, id),
      eq(deviceAccounts.userId, userId),
      eq(users.kind, "person"),
      isNotNull(deviceAccounts.verifiedAt),
      gt(deviceAccounts.verifiedAt, cutoff),
    ))
    .limit(1);
  return Boolean(row);
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new TacosError("Not signed in", 401, "Sign in at /login first");
  return user;
}

export async function requireSiteAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.siteRole !== "admin") {
    throw new TacosError("Only site admins can do that", 403);
  }
  return user;
}

export type WorkspaceContext = {
  user: SessionUser;
  workspace: { id: string; name: string; key: string; icon: string | null; createdBy: string | null };
  role: "admin" | "member";
};

export type UserWorkspace = {
  id: string;
  name: string;
  key: string;
  icon: string | null;
  role: "admin" | "member";
  createdBy: string | null;
};

export async function listUserWorkspaces(userId: string): Promise<UserWorkspace[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      key: workspaces.key,
      icon: workspaces.icon,
      createdBy: workspaces.createdBy,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    // A workspace in its owner's recycle bin is out of everyone's switcher until restored.
    .where(and(eq(workspaceMembers.userId, userId), isNull(workspaces.deletedAt)))
    // The join is otherwise free to walk the primary-key index, which orders workspaces by
    // UUID — whatever looked "first" could change with a new membership. Keep it stable.
    .orderBy(asc(workspaceMembers.createdAt), asc(workspaces.createdAt), asc(workspaces.name));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    key: row.key,
    icon: row.icon ?? null,
    role: row.role as "admin" | "member",
    createdBy: row.createdBy ?? null,
  }));
}

// Where a freshly authenticated session lands. The account's own last workspace wins,
// but only while it still exists and the account is still a member; otherwise prefer a
// workspace they created, so one person signing in never inherits another's context.
export function landingWorkspaceId(
  userId: string,
  workspaces: UserWorkspace[],
  lastWorkspaceId: string | null
): string | null {
  if (lastWorkspaceId && workspaces.some((ws) => ws.id === lastWorkspaceId)) {
    return lastWorkspaceId;
  }
  const own = workspaces.find((ws) => ws.createdBy === userId);
  return (own ?? workspaces[0])?.id ?? null;
}

export async function resolveLandingWorkspace(userId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ lastWorkspaceId: users.lastWorkspaceId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const workspaces = await listUserWorkspaces(userId);
  return landingWorkspaceId(userId, workspaces, row?.lastWorkspaceId ?? null);
}

export async function setLastWorkspace(userId: string, workspaceId: string) {
  await getDb().update(users).set({ lastWorkspaceId: workspaceId }).where(eq(users.id, userId));
}

export async function requireWorkspace(workspaceId: string): Promise<WorkspaceContext> {
  const user = await requireUser();
  const db = getDb();
  const [row] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      key: workspaces.key,
      icon: workspaces.icon,
      createdBy: workspaces.createdBy,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, user.id),
        isNull(workspaces.deletedAt)
      )
    )
    .limit(1);
  if (!row) throw new TacosError("Workspace not found or you are not a member", 404);
  return {
    user,
    workspace: {
      id: row.id,
      name: row.name,
      key: row.key,
      icon: row.icon ?? null,
      createdBy: row.createdBy ?? null,
    },
    role: row.role as "admin" | "member",
  };
}

export async function requireAdmin(workspaceId: string): Promise<WorkspaceContext> {
  const ctx = await requireWorkspace(workspaceId);
  if (ctx.role !== "admin") {
    throw new TacosError("Only workspace admins can do that", 403);
  }
  return ctx;
}
