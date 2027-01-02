"use client";

import { useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { ProjectIcon } from "@/components/icons";
import { AssigneeAvatar } from "@/components/issue-table";
import { useLocale, useT } from "@/components/i18n-context";
import { PageHead, type PageTab } from "@/components/ui/page-head";
import { useUI } from "@/components/ui-context";
import type { RoadmapBar } from "@/lib/planning/initiatives";
import { addMonths, monthKey, todayDay } from "@/lib/planning/dates";

type Zoom = "months" | "quarters" | "year";
const SPAN: Record<Zoom, number> = { months: 3, quarters: 6, year: 12 };
const ZOOMS: { id: Zoom; label: string }[] = [
  { id: "months", label: "Months" },
  { id: "quarters", label: "Quarters" },
  { id: "year", label: "Year" },
];
const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
const ROW = 52;
const HEAD = 40;

type Member = { id: string; displayName: string; avatar: string | null };

/**
 * design-final p12/02: every project the viewer can see, one row each, with a bar from the day it
 * started to its target date. The bar fills with the share of its tasks done; an orange line marks
 * today. Months, Quarters and Year show 3, 6 and 12 months. Dates change on the project, not here.
 */
export function PlanningRoadmap({ workspaceId, projects, members, tabs }: {
  workspaceId: string;
  projects: RoadmapBar[];
  members: Member[];
  tabs: PageTab[];
}) {
  const t = useT();
  const locale = useLocale();
  const { setProjectComposerOpen } = useUI();
  const [zoom, setZoom] = useState<Zoom>("quarters");
  const [today] = useState(todayDay);
  const span = SPAN[zoom];
  // The window starts at the earliest project's month, but never so early that today falls off.
  const earliest = projects.reduce((min, project) => (monthKey(project.startsAt) < min ? monthKey(project.startsAt) : min), monthKey(today));
  const latestStart = addMonths(monthKey(today), -(span - 2));
  const first = earliest < latestStart ? latestStart : earliest;
  const months = Array.from({ length: span }, (_, index) => addMonths(first, index));
  const last = months.at(-1)!;
  // Position of a day across the window, 0–100, with every month the same width.
  const at = (day: string) => {
    const month = monthKey(day);
    if (month < first) return 0;
    if (month > last) return 100;
    const [year, m] = month.split("-").map(Number);
    const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
    const index = months.indexOf(month) + (Number(day.slice(8, 10)) - 1) / days;
    return (index / span) * 100;
  };
  const people = new Map(members.map((member) => [member.id, member]));
  const label = (month: string) => {
    const [year, m] = month.split("-").map(Number);
    return new Date(year, m - 1, 1).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short" });
  };

  return (
    <>
      <PageHead
        title={t("Planning")}
        tabs={tabs}
        actions={<button type="button" onClick={() => setProjectComposerOpen(true)} className={GHOST_BTN} data-testid="roadmap-new-project"><Plus />{t("New project")}</button>}
        tabsRight={
          <span className="inline-flex items-center gap-px rounded-lg bg-elevated p-0.5" role="group" aria-label={t("Zoom")} data-testid="roadmap-zoom">
            {ZOOMS.map((one) => (
              <button key={one.id} type="button" aria-pressed={zoom === one.id} onClick={() => setZoom(one.id)} data-testid={`roadmap-zoom-${one.id}`}
                className={`h-[26px] rounded-md px-2.5 text-small transition-colors ${zoom === one.id ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-muted hover:text-text"}`}>
                {t(one.label)}
              </button>
            ))}
          </span>
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-[240px_1fr] overflow-hidden max-[600px]:grid-cols-[132px_1fr]" data-testid="roadmap">
        <div className="min-h-0 overflow-y-auto border-r border-border">
          <div className="flex items-center border-b border-border px-5 text-small text-faint" style={{ height: HEAD }}>{t("Projects")}</div>
          {projects.length === 0 && <p className="px-5 py-4 text-small text-faint">{t("No projects yet.")}</p>}
          {projects.map((project) => {
            const lead = project.leadId ? people.get(project.leadId) : undefined;
            return (
              <Link key={project.id} href={`/${workspaceId}/projects/${project.id}`} data-testid="roadmap-row"
                className="flex items-center gap-2.5 px-5 text-body text-text hover:bg-active" style={{ height: ROW }}>
                <ProjectIcon color={project.color} icon={project.icon} size={16} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {lead && <span title={t("Lead: {name}", { name: lead.displayName })}><AssigneeAvatar displayName={lead.displayName} avatar={lead.avatar} size={20} /></span>}
              </Link>
            );
          })}
        </div>
        <div className="relative min-w-0 overflow-hidden">
          <div className="flex border-b border-border" style={{ height: HEAD }}>
            {months.map((month, index) => (
              <span key={month} className={`flex min-w-0 flex-1 items-center whitespace-nowrap px-2.5 text-small tabular-nums text-faint ${index ? "border-l border-border" : ""}`}>
                <span className="truncate">{label(month)}</span>
              </span>
            ))}
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex" style={{ top: HEAD }} aria-hidden>
            {months.map((month, index) => <i key={month} className={`flex-1 ${index ? "border-l border-surface" : ""}`} />)}
          </div>
          {projects.map((project, row) => {
            const end = project.targetDate ?? today;
            if (end < `${first}-01` || project.startsAt > `${last}-31`) return null;
            const left = at(project.startsAt);
            const width = Math.max(2, at(end) - left);
            const percent = project.progress.percent;
            return (
              <Link key={project.id} href={`/${workspaceId}/projects/${project.id}`} data-testid="roadmap-bar"
                title={project.targetDate ? t("{name} · target {date}", { name: project.name, date: project.targetDate }) : t("{name} · no target date", { name: project.name })}
                className="absolute z-[1] flex h-7 items-center gap-2 overflow-hidden whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:border-border-strong"
                style={{ top: HEAD + row * ROW + 12, left: `${left}%`, width: `${width}%` }}>
                <span className="absolute inset-y-0 left-0 -z-10 bg-surface" style={{ width: `${percent}%` }} aria-hidden />
                <ProjectIcon color={project.color} icon={project.icon} size={13} />
                <span className="min-w-0 truncate">{project.name}</span>
                <span className="ml-auto pl-2 tabular-nums text-faint">{percent}%</span>
              </Link>
            );
          })}
          {today >= `${first}-01` && today <= `${last}-31` && (
            <div className="pointer-events-none absolute bottom-0 w-px bg-[#f2994a]" style={{ top: HEAD, left: `${at(today)}%` }} data-testid="roadmap-today" aria-hidden />
          )}
        </div>
      </div>
    </>
  );
}
