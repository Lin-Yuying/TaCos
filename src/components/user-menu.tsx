"use client";

import { useRef, useState } from "react";
import { ArrowLeft, CircleHelp, LogOut, ShieldCheck, UserPlus } from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { Menu, MenuItem } from "@/components/menu";
import { listSwitchableUsersAction, switchUserAction, type SwitchUser } from "@/app/admin-actions";
import { beginAddAccountAction, signOutAction } from "@/app/auth-actions";
import { stopUserRunner } from "@/components/runner-bridge";
import { clearAllLegacyCollabTokens } from "@/lib/ui/collab-cache-management";
import { useT } from "@/components/i18n-context";

export type UserInfo = {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  siteRole: "admin" | "member";
};

const AVATAR_BUTTON = "flex size-7 items-center justify-center rounded-full [box-shadow:0_2px_6px_rgba(0,0,0,0.18)]";

export function UserMenu({
  user,
  workspaceUrl,
  adminUrl,
  helpUrl,
}: {
  user: UserInfo;
  workspaceUrl?: string;
  // The Help guide. design-final p25 keeps it out of the sidebar footer, so it lives here.
  helpUrl?: string;
  // Where t("Admin console") goes for this person: the site console for a site admin, the
  // workspace-scoped one for a workspace admin, nothing for everyone else.
  adminUrl?: string | null;
}) {
  const t = useT();
  const isSiteAdmin = user.siteRole === "admin";
  const [people, setPeople] = useState<SwitchUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const refreshId = useRef(0);

  async function loadPeople() {
    // Another window may have signed in or out since the avatar menu was last opened.
    const id = ++refreshId.current;
    try {
      const result = await listSwitchableUsersAction();
      if (id !== refreshId.current) return;
      if (result.ok) setPeople(result.data.users);
      else {
        setPeople([]);
        setError(result.error);
      }
    } catch {
      if (id === refreshId.current) setError("Could not reach the server. Reload the page and try again.");
    }
  }

  async function addAccount() {
    if (switching || adding) return;
    setAdding(true);
    setError(null);
    try {
      const { pathname, search } = window.location;
      const result = await beginAddAccountAction(pathname + search);
      if (result.ok) {
        window.location.assign(result.data.next);
        return;
      }
      setError(result.error);
    } catch {
      setError("Could not open sign in. Reload the page and try again.");
    }
    setAdding(false);
  }

  async function switchTo(id: string) {
    if (switching || adding) return;
    setSwitching(id);
    setError(null);
    try {
      const { pathname, search } = window.location;
      const result = await switchUserAction(id, pathname + search);
      if (result.ok) {
        window.location.replace(result.data.url);
        return;
      }
      setError(result.error);
    } catch {
      // A build or restart in between can leave this tab holding an action the server
      // no longer knows; without this the click would just do nothing.
      setError("Could not switch accounts. Reload the page and try again.");
    }
    setSwitching(null);
  }

  return (
    <Menu
      width={224}
      align="right"
      onOpenChange={(open) => { if (open) void loadPeople(); }}
      triggerClassName={AVATAR_BUTTON}
      trigger={
        <>
          <AssigneeAvatar displayName={user.displayName} avatar={user.avatar} size={28} />
        </>
      }
    >
      {(close) => (
        <>
          <div className="px-2 py-1.5">
            <div className="text-body font-medium text-text">{user.displayName}</div>
            <div className="text-caption text-faint">@{user.username}</div>
          </div>

          {/* Above the list: a tall switch list can push a closing message out of view. */}
          {switching && (
            <div className="px-2 pb-1 text-caption text-faint">{t("Switching account…")}</div>
          )}
          {error && <div className="px-2 pb-1 text-caption text-danger">{t(error)}</div>}

          {workspaceUrl && (
            <MenuItem
              onSelect={() => {
                close();
                window.location.href = workspaceUrl;
              }}
            >
              <ArrowLeft size={13} /> {t("Back to workspace")}
            </MenuItem>
          )}

          {people && people.length > 0 && (
            <>
              <div className="my-1 border-t border-border" />
              <div className="px-2 pb-1 pt-1 text-caption uppercase tracking-wider text-faint">
                {t("Switch user")}
              </div>
              <div className="max-h-52 overflow-y-auto">
                {people.map((person) => (
                  <MenuItem key={person.id} onSelect={() => void switchTo(person.id)}>
                    <AssigneeAvatar
                      displayName={person.displayName}
                      avatar={person.avatar}
                      size={18}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="block truncate">
                        {person.displayName}
                        <span className="text-faint"> @{person.username}</span>
                      </span>
                      <span className="block truncate text-caption text-faint">
                        {person.workspaceName ?? t("No workspace")}
                      </span>
                    </span>
                  </MenuItem>
                ))}
              </div>
              {!isSiteAdmin && (
                <div className="px-2 pb-1 pt-0.5 text-caption text-faint">
                  {t("Accounts signed in on this device")}
                </div>
              )}
            </>
          )}

          <MenuItem onSelect={() => void addAccount()}>
            <UserPlus size={13} /> {t("Add account")}
          </MenuItem>

          {helpUrl && (
            <MenuItem onSelect={() => { close(); window.location.href = helpUrl; }}>
              <CircleHelp size={13} /> {t("Help")}
            </MenuItem>
          )}

          {adminUrl && (
            <>
              <div className="my-1 border-t border-border" />
              <MenuItem
                onSelect={() => {
                  close();
                  window.location.href = adminUrl;
                }}
              >
                <ShieldCheck size={13} /> {t("Admin console")}
              </MenuItem>
            </>
          )}

          <div className="my-1 border-t border-border" />
          <MenuItem
            onSelect={() => {
              close();
              // Wait for the session to be deleted before leaving the page; navigating
              // immediately can cancel the request and land back as the old account.
              if (switching || adding) return;
              setSwitching(user.id);
              setError(null);
              void (async () => {
                try {
                  const { pathname, search } = window.location;
                  await stopUserRunner(user.id);
                  clearAllLegacyCollabTokens();
                  const result = await signOutAction(pathname + search);
                  window.location.replace(result.next);
                } catch {
                  setError("Could not sign out. Reload the page and try again.");
                  setSwitching(null);
                }
              })();
            }}
          >
            <LogOut size={13} /> {t("Sign out")}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}
