"use client";

import FullCalendar, { type CalendarRef } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import multiMonthPlugin from "@fullcalendar/react/multimonth";
import interactionPlugin, { Draggable } from "@fullcalendar/react/interaction";
import zhLocale from "@fullcalendar/react/locales/zh-cn";
import classicTheme from "@fullcalendar/react/themes/classic";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";
import "@fullcalendar/react/themes/classic/palette.css";
import { GripVertical } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { updateIssueAction } from "@/app/actions";
import { useLocale, useT } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import type { IssueWithLabels } from "@/lib/issues";
import { PAGE_INSET } from "@/lib/page-chrome";
import { isCalendarTrayDrop } from "@/lib/ui/task-calendar-drag";
import { revealCalendarToday } from "@/lib/ui/task-calendar-today";

const plugins = [dayGridPlugin, multiMonthPlugin, interactionPlugin, classicTheme];
const dayView = "dayGridDay";
const monthView = "dayGridMonth";
const yearView = "multiMonthYear";
const toolbar = { left: "title", right: `${dayView},${monthView},${yearView} jumpToday prev,next` };
const compactToolbarButton = { className: "task-calendar-toolbar-button" };

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
const locales = [zhLocale];
const traySelector = "[data-unscheduled-task]";

function CalendarTodayNumber({ number }: { number: string }) {
  return <span data-calendar-today-number className="inline-grid size-6 place-items-center rounded-full bg-text font-medium tabular-nums text-bg">{number}</span>;
}

/** Tasks without dates stay within reach while the month scrolls above them. */
export default function TaskCalendar({ workspaceId, issues }: { workspaceId: string; issues: IssueWithLabels[] }) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { openIssue, setComposerOpen } = useUI();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [saved, setSaved] = useState<ReadonlyMap<string, { previous: string | null; date: string | null }>>(new Map());
  const [draggingScheduled, setDraggingScheduled] = useState(false);
  const saving = useRef(new Set<string>());
  const tray = useRef<HTMLDivElement>(null);
  const trayDropZone = useRef<HTMLElement>(null);
  const calendar = useRef<CalendarRef>(null);
  const monthArea = useRef<HTMLDivElement>(null);
  const focusToday = useRef(false);
  const todayFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(todayFrame.current), []);

  function queueTodayFocus() {
    if (!focusToday.current) return;
    cancelAnimationFrame(todayFrame.current);
    todayFrame.current = requestAnimationFrame(() => {
      const node = monthArea.current;
      if (node && revealCalendarToday(node, localDateKey(new Date()), window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
        focusToday.current = false;
      }
    });
  }

  function jumpToday() {
    focusToday.current = true;
    calendar.current?.getApi().today();
    // datesSet also queues the scroll after the date change. The explicit queue
    // covers re-clicking Today while the same day, month, or year is already open.
    queueTodayFocus();
  }

  useEffect(() => {
    const element = tray.current;
    if (!element) return;
    const draggable = new Draggable(element, {
      itemSelector: traySelector,
      minDistance: 5,
      appendTo: document.body,
      eventData: (chip) => ({ title: chip.dataset.title, allDay: true, create: false }),
    });
    return () => draggable.destroy();
  }, []);

  useEffect(() => {
    // The confirmed local result bridges the refresh. Once a fresh server value lands,
    // don't let that bridge overwrite later edits from the task panel or another member.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaved((current) => {
      if (!current.size) return current;
      const dueDates = new Map(issues.map((issue) => [issue.id, issue.dueDate ?? null]));
      const next = new Map([...current].filter(([id, change]) => dueDates.get(id) === change.previous));
      return next.size === current.size ? current : next;
    });
  }, [issues]);

  const { events, undated } = useMemo(() => {
    const events: { id: string; title: string; start: string; allDay: true }[] = [];
    const undated: IssueWithLabels[] = [];
    for (const issue of issues) {
      const actual = issue.dueDate ?? null;
      const local = saved.get(issue.id);
      const date = local && actual === local.previous ? local.date : actual;
      if (date) events.push({ id: issue.id, title: issue.title, start: date, allDay: true });
      else undated.push(issue);
    }
    return { events, undated };
  }, [issues, saved]);

  const views = useMemo(() => {
    const scheduledDays = new Set(events.map((event) => event.start));
    return {
      [monthView]: {
        // Leave day heights unset so the cells stretch to the full height of each week.
        // Hard heights break the theme's vertical borders as the rows grow.
        fixedWeekCount: false,
        showNonCurrentDates: false,
      },
      [yearView]: {
        eventDisplay: "none",
        singleMonthMinWidth: 256,
        multiMonthMaxColumns: 3,
        dayCellClass: ({ date }: { date: Date }) => scheduledDays.has(localDateKey(date))
          ? "[box-shadow:inset_0_-2px_var(--color-accent)]"
          : "",
      },
    };
  }, [events]);

  async function schedule(id: string, date: string | null, revert?: () => void) {
    const issue = issues.find((candidate) => candidate.id === id);
    if (!issue || (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) || saving.current.has(id)) {
      revert?.();
      return;
    }
    saving.current.add(id);
    setPending(new Set(saving.current));
    setError(null);
    try {
      const result = await updateIssueAction(workspaceId, id, { dueDate: date });
      if (!result.ok) {
        setError(result.error);
        revert?.();
        return;
      }
      const savedDate = result.data.dueDate ?? null;
      setSaved((current) => new Map(current).set(id, { previous: issue.dueDate ?? null, date: savedDate }));
      router.refresh();
    } catch {
      setError("Could not save. Retry.");
      revert?.();
    } finally {
      saving.current.delete(id);
      setPending(new Set(saving.current));
    }
  }

  return (
    <div data-task-calendar className="task-calendar flex min-h-0 min-w-0 flex-1 flex-col text-small">
      <div ref={monthArea} data-calendar-month className={`min-h-0 flex-1 overflow-auto overscroll-contain pb-2 ${PAGE_INSET}`}>
        <FullCalendar
          ref={calendar}
          plugins={plugins}
          initialView={monthView}
          views={views}
          locales={locales}
          locale={locale === "zh" ? "zh-cn" : "en"}
          height="auto"
          dayCellTopContent={({ isToday, date, text }) => isToday
            ? <CalendarTodayNumber number={String(date.getDate())} />
            : text || "\u00a0"}
          dayHeaderContent={({ view, isToday, date, weekdayText, text }) => view.type === dayView && isToday
            ? <span className="inline-flex items-center gap-2">{weekdayText || text}<CalendarTodayNumber number={String(date.getDate())} /></span>
            : text}
          dayMaxEvents={false}
          dayMaxEventRows={false}
          eventContent={({ event }) => (
            <span className="block w-full min-w-0 truncate text-meta leading-[1.45]" title={event.title}>{event.title}</span>
          )}
          droppable
          dropAccept={traySelector}
          dateClick={({ dateStr, view }) => {
            const date = dateStr.slice(0, 10);
            if (view.type === yearView) view.calendar.changeView(dayView, date);
            else setComposerOpen(true, null, { dueDate: date });
          }}
          drop={({ draggedEl, dateStr }) => {
            const id = draggedEl.dataset.id;
            if (id) void schedule(id, dateStr.slice(0, 10));
          }}
          editable
          eventDurationEditable={false}
          headerToolbar={toolbar}
          headerToolbarClass="task-calendar-sticky-header"
          buttons={{
            [dayView]: compactToolbarButton,
            [monthView]: compactToolbarButton,
            [yearView]: compactToolbarButton,
            jumpToday: { ...compactToolbarButton, text: t("Today"), click: jumpToday },
            prev: compactToolbarButton,
            next: compactToolbarButton,
          }}
          datesSet={queueTodayFocus}
          events={events}
          eventClick={({ event }) => openIssue(event.id)}
          eventDragStart={() => setDraggingScheduled(true)}
          eventDragStop={({ event, jsEvent }) => {
            setDraggingScheduled(false);
            const bounds = trayDropZone.current?.getBoundingClientRect();
            if (bounds && isCalendarTrayDrop(jsEvent, bounds)) void schedule(event.id, null);
          }}
          eventDrop={({ event, revert }) => void schedule(event.id, event.startStr.slice(0, 10), revert)}
        />
      </div>
      <section
        ref={trayDropZone}
        aria-label={t("Unscheduled tasks")}
        data-unschedule-drop-zone
        className={`shrink-0 border-t pt-2 pb-1 ${draggingScheduled ? "border-border-strong bg-elevated" : "border-border bg-bg"} ${PAGE_INSET}`}
      >
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h2 className="font-medium text-text">{t("Unscheduled tasks")} <span className="tabular-nums text-faint">{undated.length}</span></h2>
          <p className="text-faint">{t(draggingScheduled || undated.length === 0
            ? "Drop a task here to clear its due date."
            : "Drag a task onto a date.")}</p>
        </div>
        {error && <p role="alert" className="py-1 text-danger">{t(error)}</p>}
        <div ref={tray} data-unscheduled-tray className="flex min-h-[38px] min-w-0 items-center gap-2 overflow-x-auto overscroll-x-contain py-1">
          {undated.map((issue) => {
            const busy = pending.has(issue.id);
            return <button
              key={issue.id}
              type="button"
              data-unscheduled-task={busy ? undefined : ""}
              data-id={issue.id}
              data-title={issue.title}
              title={issue.title}
              disabled={busy}
              onClick={() => openIssue(issue.id)}
              className="inline-flex h-[30px] max-w-56 shrink-0 cursor-grab items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-surface px-2 text-text hover:bg-elevated active:cursor-grabbing disabled:cursor-wait disabled:opacity-60"
            >
              <GripVertical size={13} className="shrink-0 text-faint" aria-hidden />
              <span className="truncate">{issue.title}</span>
            </button>;
          })}
        </div>
      </section>
    </div>
  );
}
