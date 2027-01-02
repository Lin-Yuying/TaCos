"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ellipsis, MessageSquare } from "lucide-react";
import { openPeerThreadAction } from "@/app/my-agent-actions";
import { ProjectIcon } from "@/components/icons";
import { AssigneeAvatar, IssueTable } from "@/components/issue-table";
import { useLocale, useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { AgentFace } from "@/components/team-view";
import { useUI } from "@/components/ui-context";
import { ICON_BTN, PageHead } from "@/components/ui/page-head";
import type { IssueWithLabels, Member, PersonProject } from "@/lib/issues";
import type { PersonProfile } from "@/lib/org/team";
import type { ViewProperty } from "@/lib/task-view";

export type PersonTab = "assigned" | "created";

// The person is named on the page, so the assignee column would only repeat them.
const PROPERTIES: ViewProperty[] = ["id", "status", "priority", "dates"];

/**
 * A teammate's page (design-final-20261204 p14/02): breadcrumbs from Team, tabs Assigned,
 * Created and Activity, their tasks by status on the left, and who they are on the right
 * (role, email, projects, joined, the shared agents they manage, this cycle).
 */
export function PersonPage({
  workspaceId,
  viewerId,
  person,
  workspaceRole,
  projects,
  assigned,
  created,
  profile,
  tab,
}: {
  workspaceId: string;
  viewerId: string;
  person: Member;
  workspaceRole: string;
  projects: PersonProject[];
  assigned: IssueWithLabels[];
  created: IssueWithLabels[];
  profile: PersonProfile;
  tab: PersonTab;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { toast } = useUI();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [openingPeer, setOpeningPeer] = useState(false);
  const base = `/${workspaceId}/people/${person.id}`;
  const issues = tab === "created" ? created : assigned;
  const joined = profile.joinedAt ? new Date(profile.joinedAt).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", year: "numeric" }) : "—";

  async function openPeerChat() {
    if (openingPeer) return;
    setOpeningPeer(true);
    const res = await openPeerThreadAction(workspaceId, person.id);
    setOpeningPeer(false);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    router.push(`/${workspaceId}/agent?thread=${encodeURIComponent(res.data.threadId)}`);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-person-page={person.id}>
      <PageHead
        crumbs={[
          { label: t("Team"), href: `/${workspaceId}/team` },
          { label: t("Members"), href: `/${workspaceId}/team` },
          { label: person.displayName },
        ]}
        actions={(
          <>
            {person.id !== viewerId && (
              <button
                type="button"
                disabled={openingPeer}
                onClick={() => void openPeerChat()}
                className="inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text disabled:opacity-50 [&>svg]:size-3.5"
              >
                <MessageSquare />{t("Message agent")}
              </button>
            )}
            <Menu align="right" width={200} ariaLabel={t("More for {name}", { name: person.displayName })} triggerClassName={ICON_BTN} trigger={<Ellipsis size={16} />}>
              {() => (
                <>
                  {person.email && <MenuItem onSelect={() => void navigator.clipboard?.writeText(person.email ?? "")}>{t("Copy email")}</MenuItem>}
                  <MenuItem onSelect={() => router.push(`/${workspaceId}/settings#members`)}>{t("Manage members")}</MenuItem>
                </>
              )}
            </Menu>
          </>
        )}
        tabs={[
          { label: t("Assigned"), href: base, on: tab === "assigned" },
          { label: t("Created"), href: `${base}?tab=created`, on: tab === "created" },
          { label: t("Activity"), href: `/${workspaceId}/team?tab=activity&person=${person.id}`, on: false },
        ]}
      />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_300px] max-[600px]:flex max-[600px]:flex-col-reverse max-[600px]:overflow-y-auto">
        <div className="min-h-0 min-w-0 overflow-y-auto px-3 pt-4 max-[600px]:overflow-visible max-[600px]:pb-6" data-person-tasks>
          {issues.length ? (
            <IssueTable
              issues={issues}
              properties={PROPERTIES}
              collapsedStatuses={collapsed}
              onToggleStatus={(key) => setCollapsed((list) => (list.includes(key) ? list.filter((item) => item !== key) : [...list, key]))}
            />
          ) : (
            <p className="px-3 py-6 text-small text-faint">{tab === "created" ? t("No tasks created yet.") : t("Nothing assigned.")}</p>
          )}
        </div>
        <aside className="flex min-h-0 flex-col gap-[18px] overflow-y-auto border-l border-border px-5 pt-6 max-[600px]:shrink-0 max-[600px]:overflow-visible max-[600px]:border-b max-[600px]:border-l-0 max-[600px]:px-4 max-[600px]:py-4" data-person-side>
          <div className="mb-0.5 flex items-center gap-3.5">
            <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={48} />
            <span className="min-w-0">
              <h2 className="m-0 block truncate text-title font-semibold text-text">{person.displayName}</h2>
              <span className="mt-0.5 flex items-center gap-1 text-small text-faint">
                {profile.online
                  ? <><i className="inline-block size-[7px] rounded-full bg-[#4cb782]" aria-hidden />{t("Online")}</>
                  : <><i className="inline-block size-[7px] rounded-full border-[1.5px] border-border-strong" aria-hidden />{t("Away")}</>}
              </span>
            </span>
          </div>
          <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] items-baseline gap-y-2.5 text-body">
            <dt className="text-small text-faint">{t("Role")}</dt><dd className="m-0">{t(workspaceRole)}</dd>
            <dt className="text-small text-faint">{t("Email")}</dt><dd className="m-0 truncate">{person.email ?? "—"}</dd>
            <dt className="text-small text-faint">{t("Projects")}</dt>
            <dd className="m-0 flex min-w-0 items-center gap-1.5">
              {projects.length ? (
                <>
                  {projects.map((project) => <ProjectIcon key={project.id} color={project.color} icon={project.icon} size={14} />)}
                  <span className="truncate text-faint">{projects.map((project) => project.name).join(", ")}</span>
                </>
              ) : <span className="text-faint">—</span>}
            </dd>
            <dt className="text-small text-faint">{t("Joined")}</dt><dd className="m-0 tabular-nums">{joined}</dd>
            {profile.manages.length > 0 && (
              <>
                <dt className="text-small text-faint">{t("Manages")}</dt>
                <dd className="m-0 flex min-w-0 flex-wrap items-center gap-1.5">
                  {profile.manages.map((agent) => (
                    <span key={agent.id} className="flex items-center gap-1.5"><AgentFace size={18} />{agent.name}</span>
                  ))}
                </dd>
              </>
            )}
          </dl>
          {profile.cycleTasks !== null && (
            <div>
              <div className="mb-1 text-small text-faint">{t("This cycle")}</div>
              <div className="text-body tabular-nums">{profile.cycleTasks === 1 ? t("1 task") : t("{n} tasks", { n: profile.cycleTasks })}</div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
