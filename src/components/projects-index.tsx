"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowDownUp, ChevronDown, ChevronRight, ListFilter, Plus, Search, X } from "lucide-react";
import { PinnedIcon } from "@/components/ui/pinned-icon";
import { useLocale, useT } from "@/components/i18n-context";
import { AssigneeAvatar } from "@/components/issue-table";
import { ProjectIcon } from "@/components/icons";
import { Menu, MenuItem } from "@/components/menu";
import { EntityRow } from "@/components/ui/entity-row";
import { ICON_BTN, PageHead, PRIMARY_BTN } from "@/components/ui/page-head";
import { ProjectStatusGlyph } from "@/components/project-meta";
import { HEALTH_DOT } from "@/components/project-latest-update";
import { usePins, useUI } from "@/components/ui-context";
import { PROJECT_HEALTH, PROJECT_PHASES, type ProjectHealth, type ProjectProperties } from "@/lib/project-overview-details";
import { SEARCH_FIELD } from "@/lib/page-chrome";

type Person = { id: string; displayName: string; avatar: string | null };
type ProjectRow = {
  id: string;
  name: string;
  key: string;
  icon: string | null;
  color: string;
  summary: string;
  status: ProjectProperties["status"];
  health: ProjectHealth | null;
  targetDate: string | null;
  done: number;
  total: number;
  lead: Person | null;
  updatedAt: string | null;
  createdAt: string | null;
};
type Tab = "active" | "completed" | "all";
type Sort = "target" | "name" | "updated" | "created";
const SORTS: [Sort, string][] = [["target", "Target date"], ["name", "Name"], ["updated", "Last updated"], ["created", "Created"]];
const HEALTH_TEXT = { on_track: "text-[#17694a]", at_risk: "text-[#8a6d0b]", off_track: "text-[#a9541a]" } as const;
const GRID = "grid grid-cols-[minmax(0,1fr)_148px_136px_166px_126px_96px] items-center @max-[900px]:@min-[600px]:grid-cols-[minmax(0,1fr)_148px_92px] @max-[600px]:grid-cols-[minmax(0,1fr)_auto] @max-[600px]:gap-2.5 max-[600px]:grid-cols-[minmax(0,1fr)_auto] max-[600px]:gap-2.5";
const WIDE = "@max-[900px]:hidden";
const TOOL = "flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small hover:bg-elevated hover:text-text [&>svg]:size-3.5";

/**
 * design-final p08/01, All projects: Active / Completed / All, one row per project with its
 * summary, status, the health of its latest update, progress (done of all tasks), lead and target
 * date. On Active the completed projects fold into a "Completed" group at the bottom.
 */
export function ProjectsIndex({ workspaceId, projects, tab }: { workspaceId: string; projects: ProjectRow[]; tab: Tab }) {
  const t = useT(), locale = useLocale();
  const { setProjectComposerOpen } = useUI();
  const { pins } = usePins();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [sort, setSort] = useState<Sort>("target");
  const [leadFilter, setLeadFilter] = useState<string | null>(null);
  const [healthFilter, setHealthFilter] = useState<ProjectHealth | "none" | null>(null);
  const [completedOpen, setCompletedOpen] = useState(false);
  const needle = query.trim().toLocaleLowerCase();
  const projectPins = new Map(pins.filter((pin) => pin.kind === "project").map((pin) => [pin.id, pin.pinnedAt]));
  const matching = projects.filter((project) =>
    (!needle || [project.name, project.key, project.summary].some((part) => part.toLocaleLowerCase().includes(needle))) &&
    (!leadFilter || project.lead?.id === leadFilter) &&
    (!healthFilter || (healthFilter === "none" ? !project.health : project.health === healthFilter)));
  const compare = (a: ProjectRow, b: ProjectRow) => {
    const pinned = (projectPins.get(b.id) ?? "").localeCompare(projectPins.get(a.id) ?? "");
    if (pinned) return pinned;
    if (sort === "name") return a.name.localeCompare(b.name, locale);
    if (sort === "updated") return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    if (sort === "created") return (b.createdAt ?? "").localeCompare(a.createdAt ?? "");
    return (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999") || a.name.localeCompare(b.name, locale);
  };
  const completed = (project: ProjectRow) => project.status === "done";
  const active = matching.filter((project) => !completed(project)).sort(compare);
  const done = matching.filter(completed).sort(compare);
  const shown = tab === "completed" ? done : tab === "all" ? [...matching].sort(compare) : active;
  const leads = [...new Map(projects.flatMap((project) => project.lead ? [[project.lead.id, project.lead] as const] : [])).values()];
  const filters = (leadFilter ? 1 : 0) + (healthFilter ? 1 : 0);
  const href = (key: Tab) => `/${workspaceId}/projects${key === "active" ? "" : `?tab=${key}`}`;
  const date = (day: string | null) => day
    ? new Date(`${day}T00:00:00`).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" })
    : t("No date");

  const row = (project: ProjectRow) => {
    const link = `/${workspaceId}/projects/${project.id}`;
    const percent = project.total ? Math.round((project.done / project.total) * 100) : 0;
    return (
      <li key={project.id} data-project-row={project.id}>
        <EntityRow kind="project" id={project.id} title={project.name} placement="overlay" inlinePin>
          {(renameField) => (
            <div className={`${GRID} min-h-[52px] rounded-lg px-3 transition-colors hover:bg-active max-[600px]:pr-9 [@media(hover:none)]:pr-9`}>
              <div className="relative flex min-w-0 items-center gap-2.5 pr-6 @max-[600px]:pr-0 max-[600px]:pr-0">
                {projectPins.has(project.id) && <span data-project-pin role="img" aria-label={t("Pinned")} className="pointer-events-none absolute -left-4 top-1/2 -translate-y-1/2"><PinnedIcon /></span>}
                <span className="shrink-0"><ProjectIcon color={project.color} icon={project.icon} size={16} /></span>
                {renameField ? <span className="relative h-6 min-w-0 flex-1">{renameField}</span> : (
                  <Link href={link} className="flex min-w-0 flex-1 flex-col py-1.5" title={project.name}>
                    <span className="truncate text-body text-text">{project.name}</span>
                    {project.summary && <span className="mt-0.5 truncate text-small text-faint">{project.summary}</span>}
                  </Link>
                )}
              </div>
              <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-small text-text">
                <ProjectStatusGlyph status={project.status} />{project.status ? t(PROJECT_PHASES[project.status]) : <span className="text-faint">{t("No status")}</span>}
              </span>
              <span className={`flex items-center gap-1.5 whitespace-nowrap text-small ${WIDE} ${project.health ? HEALTH_TEXT[project.health] : "text-faint"}`}>
                {project.health ? <><i aria-hidden className="inline-block size-1.5 rounded-full" style={{ background: HEALTH_DOT[project.health] }} />{t(PROJECT_HEALTH[project.health])}</> : t("No update")}
              </span>
              <span className={`flex items-center gap-2 text-meta tabular-nums text-faint ${WIDE}`} data-project-progress>
                <span className="relative inline-block h-1 w-16 rounded-sm bg-elevated"><i className="absolute inset-y-0 left-0 rounded-sm bg-[#4cb782]" style={{ width: `${percent}%` }} /></span>
                {t("{done} of {total}", { done: String(project.done), total: String(project.total) })}
              </span>
              <span className={`flex min-w-0 items-center gap-1.5 text-small text-text ${WIDE}`}>
                {project.lead ? <><AssigneeAvatar displayName={project.lead.displayName} avatar={project.lead.avatar} size={18} /><span className="truncate">{project.lead.displayName.split(" ")[0]}</span></> : <span className="text-faint">—</span>}
              </span>
              <span className={`text-meta tabular-nums @max-[600px]:hidden max-[600px]:hidden ${project.targetDate ? "text-muted" : "text-faint"}`}>{date(project.targetDate)}</span>
            </div>
          )}
        </EntityRow>
      </li>
    );
  };

  const filterAndSort = (
    <>
      <Menu ariaLabel={t("Filter")} width={220} align="right" triggerClassName={`${TOOL} ${filters ? "bg-elevated text-text" : "text-muted"}`}
        trigger={<><ListFilter aria-hidden />{t("Filter")}{filters > 0 && <span className="text-caption tabular-nums text-accent">{filters}</span>}</>}>
        {(close) => <>
          <div className="px-2 py-1 text-caption font-medium text-faint">{t("Health")}</div>
          {([...Object.keys(PROJECT_HEALTH), "none"] as (ProjectHealth | "none")[]).map((value) => (
            <MenuItem key={value} active={healthFilter === value} onSelect={() => { setHealthFilter(healthFilter === value ? null : value); close(); }}>
              {value === "none" ? t("No update") : t(PROJECT_HEALTH[value])}
            </MenuItem>
          ))}
          <div className="mt-2.5 px-2 py-1 text-caption font-medium text-faint">{t("Lead")}</div>
          {leads.map((person) => (
            <MenuItem key={person.id} active={leadFilter === person.id} onSelect={() => { setLeadFilter(leadFilter === person.id ? null : person.id); close(); }}>
              <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={16} />{person.displayName}
            </MenuItem>
          ))}
          {filters > 0 && <div className="mt-2.5"><MenuItem onSelect={() => { setLeadFilter(null); setHealthFilter(null); close(); }}>{t("Clear filters")}</MenuItem></div>}
        </>}
      </Menu>
      <Menu ariaLabel={t("Sort")} width={200} align="right" triggerClassName={`${TOOL} text-muted`}
        trigger={<><ArrowDownUp aria-hidden />{t(SORTS.find(([value]) => value === sort)![1])}</>}>
        {(close) => SORTS.map(([value, label]) => <MenuItem key={value} active={sort === value} onSelect={() => { setSort(value); close(); }}>{t(label)}</MenuItem>)}
      </Menu>
    </>
  );

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHead title={t("Projects")}
        tabs={(["active", "completed", "all"] as Tab[]).map((key) => ({ label: t(key === "active" ? "Active" : key === "completed" ? "Completed" : "All"), href: href(key), on: tab === key }))}
        actions={<>
          {searching || query ? (
            <label className={`${SEARCH_FIELD} w-[220px] max-[600px]:w-28`}>
              <Search size={13} className="shrink-0" aria-hidden />
              <input autoFocus={!query} aria-label={t("Search projects")} placeholder={t("Search projects")} value={query} onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Escape" && !query) setSearching(false); }}
                className="min-w-0 flex-1 border-0 bg-transparent text-small text-text outline-none placeholder:text-faint" />
              <button type="button" aria-label={t("Clear search")} onClick={() => { setQuery(""); setSearching(false); }} className="shrink-0 text-faint hover:text-text"><X size={12} aria-hidden /></button>
            </label>
          ) : <button type="button" aria-label={t("Search projects")} title={t("Search projects")} onClick={() => setSearching(true)} className={ICON_BTN}><Search aria-hidden /></button>}
          <button type="button" data-testid="projects-new" aria-label={t("New project")} title={t("New project")} onClick={() => setProjectComposerOpen(true)} className={`${PRIMARY_BTN} ml-1 max-[600px]:px-2`}><Plus aria-hidden /><span className="max-[600px]:hidden">{t("New project")}</span></button>
        </>}
        tabsRight={<div className="hidden items-center gap-1 min-[601px]:flex">{filterAndSort}</div>} />
      <div className="hidden shrink-0 items-center gap-1 overflow-x-auto border-b border-border-soft px-3 py-1.5 max-[600px]:flex">
        {filterAndSort}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 pb-6 pt-1">
        <div className="max-w-[1160px]">
        <div aria-hidden className={`${GRID} h-9 px-3 text-meta font-medium text-faint @max-[600px]:hidden max-[600px]:hidden`}>
          <span>{t("Name")}</span><span>{t("Status")}</span><span className={WIDE}>{t("Health")}</span>
          <span className={WIDE}>{t("Progress")}</span><span className={WIDE}>{t("Lead")}</span><span>{t("Target")}</span>
        </div>
        {shown.length === 0 && (tab !== "active" || done.length === 0) ? (
          <p className="px-3 py-5 text-small text-muted">{t(needle || filters ? "No matching projects" : "No projects to show.")}</p>
        ) : (
          <ul aria-label={t("Projects")} className="flex flex-col">{shown.map(row)}</ul>
        )}
        {tab === "active" && done.length > 0 && (
          <div className="mt-2">
            <button type="button" aria-expanded={completedOpen} onClick={() => setCompletedOpen(!completedOpen)} data-testid="projects-completed-group"
              className="flex h-9 items-center gap-1.5 rounded-md px-3 text-small text-muted hover:text-text">
              {completedOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}{t("Completed")}<span className="tabular-nums text-faint">{done.length}</span>
            </button>
            {completedOpen && <ul aria-label={t("Completed")} className="flex flex-col">{done.map(row)}</ul>}
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
