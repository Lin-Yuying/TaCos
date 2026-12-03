"use client";

import Link from "next/link";
import { useState } from "react";
import { MoreHorizontal, Plus, Search } from "lucide-react";
import { PinnedIcon } from "@/components/ui/pinned-icon";
import { useLocale, useT } from "@/components/i18n-context";
import { AssigneeAvatar } from "@/components/issue-table";
import { ProjectIcon } from "@/components/icons";
import { Menu, MenuItem } from "@/components/menu";
import { EntityRow } from "@/components/ui/entity-row";
import { usePins, useUI } from "@/components/ui-context";
import { PAGE_HEADER, PAGE_INSET, PAGE_LEFT, PAGE_TITLE, SEARCH_FIELD } from "@/lib/page-chrome";

type ProjectRow = {
  id: string;
  name: string;
  key: string;
  members: { id: string; displayName: string; avatar: string | null }[];
  updatedAt: string | null;
  icon: string | null;
  color: string;
  tasks: number;
  createdAt: string | null;
};

const GRID = "grid grid-cols-[minmax(0,1fr)_96px_clamp(125px,18cqw,210px)_94px_94px] items-center gap-2 @max-[650px]:grid-cols-[minmax(0,1fr)_46px]";
const ROW_INSET = `${PAGE_LEFT} pr-[calc(var(--page-gutter,24px)+34px)]`;
const DATE = "text-small tabular-nums text-faint";
const LINK = "rounded text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-accent";

export function ProjectsIndex({ workspaceId, projects }: { workspaceId: string; projects: ProjectRow[] }) {
  const t = useT(), locale = useLocale();
  const { setProjectComposerOpen } = useUI();
  const { pins } = usePins();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const matching = needle ? projects.filter((project) =>
    [project.name, project.key].some((part) => part.toLocaleLowerCase().includes(needle))) : projects;
  const projectPins = new Map(pins.filter((pin) => pin.kind === "project").map((pin) => [pin.id, pin.pinnedAt]));
  // A newly pinned project takes the first row; unpinned rows retain server order.
  const shown = [...matching].sort((a, b) => (projectPins.get(b.id) ?? "").localeCompare(projectPins.get(a.id) ?? ""));
  const format = (iso: string, details = false) => new Date(iso).toLocaleString(locale === "zh" ? "zh-CN" : "en", {
    year: "numeric", month: "short", day: "numeric", ...(details ? { hour: "numeric", minute: "2-digit" } : {}),
  });
  const date = (iso: string | null, kind: "created" | "updated") => iso
    ? <time data-project-date={kind} dateTime={iso} title={`${t(kind === "created" ? "Created" : "Updated")}: ${format(iso, true)}`} className="whitespace-nowrap" suppressHydrationWarning>{format(iso)}</time>
    : <span data-project-date={kind} title={t(kind === "created" ? "Created" : "No recorded update")}>–</span>;
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={PAGE_HEADER}>
        <h1 className={PAGE_TITLE}>{t("All projects")}</h1>
        <span className="text-small tabular-nums text-faint">{needle ? `${shown.length} / ${projects.length}` : projects.length}</span>
        <div className="ml-auto flex min-w-0 max-w-[58%] items-center gap-2">
        <label className={`${SEARCH_FIELD} w-[260px] flex-1`}>
          <Search size={13} className="shrink-0" aria-hidden />
          <input aria-label={t("Search projects")} placeholder={t("Search projects")} value={query} onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 border-0 bg-transparent text-small text-text outline-none placeholder:text-faint" />
        </label>
        <Menu align="right" width={175} ariaLabel={t("Projects actions")}
          triggerClassName="inline-flex size-[30px] items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text"
          trigger={<MoreHorizontal size={15} aria-hidden />}>
          {(close) => <MenuItem onSelect={() => { close(); setProjectComposerOpen(true); }}><Plus size={14} aria-hidden />{t("New project")}</MenuItem>}
        </Menu>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {shown.length === 0 ? (
          <p className={`${PAGE_INSET} py-5 text-small text-muted`}>{t(needle ? "No matching projects" : "No projects to show.")}</p>
        ) : (
          <>
          <div aria-hidden className={`${GRID} ${ROW_INSET} border-b border-border py-2 text-small text-muted @max-[650px]:hidden`}>
            <span className="-translate-x-[2px]">{t("Project")}</span><span>{t("Tasks")}</span><span>{t("Members")}</span><span>{t("Created")}</span><span>{t("Updated")}</span>
          </div>
          <ul aria-label={t("All projects")} className="flex flex-col gap-[2px] pb-4">
            {shown.map((project) => {
              const href = `/${workspaceId}/projects/${project.id}`;
              const pin = projectPins.has(project.id) ? (
                <span data-project-pin role="img" aria-label={t("Pinned")} className="pointer-events-none absolute -left-4 top-1/2 -translate-y-1/2">
                  <PinnedIcon />
                </span>
              ) : null;
              return (
                <li key={project.id} data-project-row={project.id} className="hover:bg-active">
                  <EntityRow kind="project" id={project.id} title={project.name} placement="directory" inlinePin>
                    {(renameField) => <div className={`${GRID} ${ROW_INSET} min-h-11 py-1`}>
                      {renameField ? (
                        <div className="relative flex min-w-0 items-center gap-2 text-body font-medium">
                          {pin}
                          <span className="shrink-0"><ProjectIcon color={project.color} icon={project.icon} size={16} /></span>
                          <span className="relative h-6 min-w-0 flex-1">{renameField}</span>
                        </div>
                      ) : (
                        <Link href={href} className={`${LINK} relative flex min-w-0 items-center gap-2 py-1.5 !text-text`} title={project.name}>
                          {pin}
                          <span className="shrink-0"><ProjectIcon color={project.color} icon={project.icon} size={16} /></span>
                          <span className="truncate text-body font-medium">{project.name}</span>
                        </Link>
                      )}
                  <Link href={`${href}?tab=issues`} title={t("Tasks")} aria-label={`${t("Tasks")}: ${project.tasks}`}
                    className={`${LINK} py-1.5 text-small tabular-nums`}>
                    {project.tasks}
                  </Link>
                  <div data-project-members className="min-w-0 text-small text-muted @max-[650px]:col-span-full @max-[650px]:pl-6">
                    <span className="sr-only">{t("Members")}</span>
                    {project.members.length ? (
                      <ul className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 py-1">
                        {project.members.map((person) => (
                          <li key={person.id} className="flex min-w-0 max-w-full items-center gap-1.5" title={person.displayName}>
                            <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={16} />
                            <span className="min-w-0 truncate">{person.displayName}</span>
                          </li>
                        ))}
                      </ul>
                    ) : <span className="text-faint">–</span>}
                  </div>
                  <div className={`${DATE} @max-[650px]:hidden`}>{date(project.createdAt, "created")}</div>
                  <div className={`${DATE} @max-[650px]:hidden`}>{date(project.updatedAt, "updated")}</div>
                  <div className={`${DATE} col-span-full flex flex-wrap gap-x-3 gap-y-0.5 pb-1 pl-6 @min-[650px]:hidden`}>
                    <span>{t("Created")}: {date(project.createdAt, "created")}</span>
                    <span>{t("Updated")}: {date(project.updatedAt, "updated")}</span>
                  </div>
                    </div>}
                  </EntityRow>
                </li>
              );
            })}
          </ul>
          </>
        )}
      </div>
    </div>
  );
}
