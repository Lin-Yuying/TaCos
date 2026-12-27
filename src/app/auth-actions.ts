"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import net from "node:net";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import {
  BUILTIN_AVATAR_PREFIX,
  builtinAvatarId,
  nextFreeAvatar,
} from "@/lib/avatars";
import { createSiteMember, setMemberDisplayName, setMemberEmail } from "@/lib/admin";
import { asLocale, LOCALE_COOKIE, type Locale } from "@/lib/i18n";
import {
  createSession,
  createVerifiedDeviceSession,
  deleteSession,
  DEVICE_VERIFICATION_UNAVAILABLE,
  signIn,
  getSessionUser,
  hasDeviceVerificationSchema,
  isSecureCookie,
  landingWorkspaceId,
  linkVerifiedDeviceAccount,
  listDeviceAccounts,
  listUserWorkspaces,
  requireAdmin,
  requireUser,
  requireWorkspace,
  revokeCurrentSessionToken,
  setSessionCookie,
} from "@/lib/auth";
import { accountLanding, rememberAccountLanding } from "@/lib/account-landing-route";
import { normalizeUsername } from "@/lib/mentions";
import {
  createWorkspace,
  deleteWorkspace,
  joinWorkspace,
  inviteMember,
  inviteTeammates,
  leaveWorkspace,
  restoreWorkspace,
  TacosError,
  rotateJoinCode,
  rotateJoinInvite,
  setMemberRole,
  removeMember,
  type Project,
} from "@/lib/issues";

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_IP_LIMIT = 60;
const AUTH_GLOBAL_LIMIT = 300;
const AUTH_MAX_BUCKETS = 10_000;

type ThrottleBucket = { count: number; resetAt: number };
const globalAuth = globalThis as typeof globalThis & { __tacosAuthThrottle?: Map<string, ThrottleBucket> };
function authBuckets(): Map<string, ThrottleBucket> {
  if (!globalAuth.__tacosAuthThrottle) globalAuth.__tacosAuthThrottle = new Map();
  return globalAuth.__tacosAuthThrottle;
}

function consumeBucket(key: string, limit: number, now: number): boolean {
  const map = authBuckets();
  const existing = map.get(key);
  if (!existing || existing.resetAt <= now) {
    if (map.size >= AUTH_MAX_BUCKETS) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    return true;
  }
  if (existing.count >= limit) return false;
  existing.count += 1;
  map.delete(key);
  map.set(key, existing);
  return true;
}

async function checkAuthThrottle(scope: string): Promise<void> {
  let ip = "unknown";
  try {
    const hdrs = await headers();
    const raw = hdrs.get("x-forwarded-for")?.split(",")[0]?.trim()
      ?? hdrs.get("x-real-ip")?.trim()
      ?? "";
    if (raw.length > 0 && raw.length <= 45 && net.isIP(raw)) ip = raw;
  } catch {
    // Outside request context (tests)
  }
  const now = Date.now();
  if (!consumeBucket(`${scope}:global`, AUTH_GLOBAL_LIMIT, now) || !consumeBucket(`${scope}:ip:${ip}`, AUTH_IP_LIMIT, now)) {
    throw new TacosError("Too many requests. Try again later.", 429);
  }
}

async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof TacosError) return { ok: false, error: err.message };
    console.error("[auth-action]", err);
    return { ok: false, error: "Something went wrong" };
  }
}

export async function registerAction(input: {
  username: string;
  displayName: string;
  password: string;
}): Promise<ActionResult<{ next: string }>> {
  return run(async () => {
    if (process.env.TACOS_ALLOW_SIGNUP === "0") {
      throw new TacosError("Registration is disabled on this server", 403);
    }
    await checkAuthThrottle("register");
    const { id } = await createSiteMember(input);
    const active = await getSessionUser();
    await revokeCurrentSessionToken();
    await linkVerifiedDeviceAccount(id, { rotate: !active });
    const token = await createSession(id);
    await setSessionCookie(token);
    return { next: "/" };
  });
}

// Add another device account without revoking the signed-in account's device link.
export async function beginAddAccountAction(currentRoute?: string): Promise<ActionResult<{ next: string }>> {
  return run(async () => {
    const actor = await requireUser();
    if (!hasDeviceVerificationSchema()) throw new TacosError(DEVICE_VERIFICATION_UNAVAILABLE, 503);
    await rememberAccountLanding(actor, currentRoute);
    return { next: "/login?add_account=1" };
  });
}

export async function loginAction(input: {
  username: string;
  password: string;
  addingAccount?: boolean;
}): Promise<ActionResult<{ next: string }>> {
  return run(async () => {
    await checkAuthThrottle("login");
    if (input.addingAccount && !hasDeviceVerificationSchema()) {
      throw new TacosError(DEVICE_VERIFICATION_UNAVAILABLE, 503);
    }
    const existingSession = await getSessionUser();
    const user = await signIn(normalizeUsername(input.username), input.password);
    // If persisting credential proof fails, don't replace the outgoing browser session.
    const rotate = !input.addingAccount && !existingSession;
    await linkVerifiedDeviceAccount(user.id, { rotate });
    await revokeCurrentSessionToken();
    const token = await createSession(user.id);
    await setSessionCookie(token);
    if (input.addingAccount) {
      const account = await getSessionUser();
      if (account?.id === user.id) {
        const next = await accountLanding(account).catch(() => null);
        if (next) return { next };
      }
    }
    const workspaces = await listUserWorkspaces(user.id);
    const landing = landingWorkspaceId(user.id, workspaces, user.lastWorkspaceId ?? null);
    return { next: landing ? `/${landing}` : "/" };
  });
}

// Saved on the account so it follows the person to other browsers, and in a cookie so
// the sign-in screens of this browser match.
export async function saveLocaleAction(locale: string): Promise<ActionResult<{ locale: Locale }>> {
  return run(async () => {
    const chosen = asLocale(locale);
    if (!chosen) throw new TacosError("Unsupported language", 400);
    const user = await getSessionUser();
    if (user) {
      await getDb().update(users).set({ locale: chosen }).where(eq(users.id, user.id));
    }
    const store = await cookies();
    store.set(LOCALE_COOKIE, chosen, {
      sameSite: "lax",
      secure: await isSecureCookie(),
      path: "/",
      maxAge: 60 * 60 * 24 * 730,
    });
    revalidatePath("/", "layout");
    return { locale: chosen };
  });
}

// Normal sign-out revokes the outgoing token and local link before resuming an
// account which this device has already authenticated. Never use site-admin
// impersonation for this transition. Stale/unauthenticated requests go to login.
export async function signOutAction(currentRoute?: string): Promise<{ next: string }> {
  const actor = await getSessionUser();
  if (actor) await rememberAccountLanding(actor, currentRoute).catch(() => {});
  const outgoing = await deleteSession();
  let next = "/login";
  if (actor && outgoing === actor.id) {
    try {
      const targets = await listDeviceAccounts({ verifiedOnly: true });
      for (const target of targets) {
        if (target.id === outgoing || target.siteRole === "admin") continue;
        const landing = await accountLanding(target);
        const token = await createVerifiedDeviceSession(target.id);
        if (!token) continue; // Link was revoked concurrently; try the next eligible account.
        await setSessionCookie(token);
        next = landing;
        break;
      }
    } catch {
      // Sign-out has already completed. Prefer sign-in over keeping the old session.
    }
  }
  revalidatePath("/", "layout");
  return { next };
}

// An invite's "sign in as a different user" deliberately asks for credentials
// and keeps its invite URL rather than choosing a remembered account.
export async function logoutAction() {
  await deleteSession();
  revalidatePath("/", "layout");
}

// Client resizes to 128x128 before uploading, so the cap only has to catch abuse.
const MAX_AVATAR_CHARS = 300_000;
const AVATAR_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

export async function saveAvatarAction(
  avatar: string | null
): Promise<ActionResult<{ avatar: string | null }>> {
  return run(async () => {
    const user = await getSessionUser();
    if (!user) throw new TacosError("Not signed in", 401);
    const db = getDb();
    let stored: string | null = null;
    if (avatar == null) {
      // Removing an upload returns to an animal nobody else on this server uses.
      const everyone = await db.select({ id: users.id, avatar: users.avatar }).from(users);
      stored = nextFreeAvatar(
        everyone.filter((row) => row.id !== user.id).map((row) => row.avatar)
      );
    } else {
      const builtin = builtinAvatarId(avatar);
      if (builtin) {
        stored = `${BUILTIN_AVATAR_PREFIX}${builtin}`;
      } else if (AVATAR_DATA_URL.test(avatar) && avatar.length <= MAX_AVATAR_CHARS) {
        stored = avatar;
      } else {
        throw new TacosError(
          "Pick one of the taco ingredients, or upload a PNG, JPEG or WebP image under 200 KB"
        );
      }
    }
    await db
      .update(users)
      .set({ avatar: stored })
      .where(eq(users.id, user.id));
    revalidatePath("/", "layout");
    return { avatar: stored };
  });
}

export async function saveDisplayNameAction(displayName: string): Promise<ActionResult<void>> {
  return run(async () => {
    const user = await getSessionUser();
    if (!user) throw new TacosError("Not signed in", 401);
    await setMemberDisplayName(user.id, displayName);
    revalidatePath("/", "layout");
  });
}

export async function saveEmailAction(email: string): Promise<ActionResult<void>> {
  return run(async () => {
    const user = await getSessionUser();
    if (!user) throw new TacosError("Not signed in", 401);
    await setMemberEmail(user.id, email);
    revalidatePath("/", "layout");
  });
}

export async function createWorkspaceAction(input: {
  name: string;
  key?: string;
}): Promise<ActionResult<{ id: string; name: string; key: string; joinCode: string }>> {
  return run(async () => {
    const user = await getSessionUser();
    if (!user) throw new TacosError("Not signed in", 401);
    const result = await createWorkspace({ ...input, adminUserId: user.id });
    revalidatePath("/", "layout");
    return result;
  });
}

export async function joinWorkspaceAction(input: {
  code: string;
}): Promise<ActionResult<{ id: string; name: string; key: string }>> {
  return run(async () => {
    await checkAuthThrottle("join");
    const user = await getSessionUser();
    if (!user) throw new TacosError("Not signed in", 401);
    const result = await joinWorkspace({ code: input.code, userId: user.id });
    revalidatePath("/", "layout");
    return result;
  });
}

// H-COLLAB-12: add an existing account to the workspace. Admins only.
export async function inviteMemberAction(
  workspaceId: string,
  who: string
): Promise<ActionResult<{ id: string; username: string; displayName: string }>> {
  return run(async () => {
    await checkAuthThrottle("invite");
    await requireAdmin(workspaceId);
    const member = await inviteMember(workspaceId, who);
    revalidatePath(`/${workspaceId}`, "layout");
    return member;
  });
}

// design-final p14/03: emails or user names, one role for all of them. Admins only.
export async function inviteTeammatesAction(workspaceId: string, entries: string[], role: "member" | "admin") {
  return run(async () => {
    await checkAuthThrottle("invite");
    const ws = await requireAdmin(workspaceId);
    const outcome = await inviteTeammates(workspaceId, entries, role === "admin" ? "admin" : "member", ws.user.id);
    if (outcome.added.length) revalidatePath(`/${workspaceId}`, "layout");
    return outcome;
  });
}

export async function rotateJoinInviteAction(workspaceId: string) {
  return run(async () => {
    const ws = await requireAdmin(workspaceId);
    return rotateJoinInvite(workspaceId, ws.user.id);
  });
}

export async function rotateJoinCodeAction(workspaceId: string): Promise<ActionResult<{ code: string }>> {
  return run(async () => {
    const ws = await requireAdmin(workspaceId);
    const code = await rotateJoinCode(workspaceId, ws.user.id);
    return { code };
  });
}

export async function setMemberRoleAction(workspaceId: string, userId: string, role: "admin" | "member") {
  return run(async () => {
    const { user } = await requireAdmin(workspaceId);
    await setMemberRole(workspaceId, userId, role, user.id);
    revalidatePath("/", "layout");
  });
}

export async function removeMemberAction(workspaceId: string, userId: string) {
  return run(async () => {
    const ws = await requireAdmin(workspaceId);
    if (ws.user.id === userId) {
      throw new TacosError("You cannot remove yourself from the workspace", 400);
    }
    await removeMember(workspaceId, userId, ws.user.id);
    revalidatePath("/", "layout");
  });
}

// Anyone who joined by invitation may walk away again; the owner cannot leave their own
// team from here — the issues stay either way.
export async function leaveWorkspaceAction(workspaceId: string) {
  return run(async () => {
    const ws = await requireWorkspace(workspaceId);
    if (ws.workspace.createdBy === ws.user.id) {
      throw new TacosError("The workspace owner cannot leave — delete it from Settings instead", 400);
    }
    await leaveWorkspace(workspaceId, ws.user.id);
    revalidatePath("/", "layout");
  });
}

export async function deleteWorkspaceAction(workspaceId: string, confirmation: string) {
  return run(async () => {
    const ws = await requireWorkspace(workspaceId);
    await deleteWorkspace(workspaceId, ws.user.id, confirmation);
    revalidatePath("/", "layout");
  });
}

// Restoring comes from the recycle bin, where the workspace is already hidden from
// requireWorkspace — the owner check lives in the business layer instead.
export async function restoreWorkspaceAction(workspaceId: string) {
  return run(async () => {
    const user = await getSessionUser();
    if (!user) throw new TacosError("Not signed in", 401);
    const restored = await restoreWorkspace(workspaceId, user.id);
    revalidatePath("/", "layout");
    return restored;
  });
}

export type { Project };
