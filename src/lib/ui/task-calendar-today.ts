/** Bring today into view inside the calendar without scrolling the workspace or tray. */
export function revealCalendarToday(scroller: HTMLElement, date: string, reducedMotion: boolean): boolean {
  const cell = scroller.querySelector<HTMLElement>(`[role="cell"][data-date="${date}"]`)
    ?? scroller.querySelector<HTMLElement>(`[data-date="${date}"][aria-current="date"]`);
  if (!cell) return false;
  const viewport = scroller.getBoundingClientRect();
  const day = cell.getBoundingClientRect();
  const toolbar = scroller.querySelector<HTMLElement>(".task-calendar-sticky-header");
  const covered = toolbar?.getBoundingClientRect().height ?? 0;
  const visibleTop = viewport.top + covered;
  if (day.top < visibleTop + 6 || day.bottom > viewport.bottom - 6) {
    const inset = Math.max(8, (scroller.clientHeight - covered - day.height) / 2);
    scroller.scrollTop = Math.max(0, scroller.scrollTop + day.top - visibleTop - inset);
  }
  if (!reducedMotion) {
    const badge = cell.querySelector<HTMLElement>("[data-calendar-today-number]")
      ?? scroller.querySelector<HTMLElement>("[data-calendar-today-number]");
    badge?.animate?.([{ transform: "scale(1.3)" }, { transform: "scale(1)" }], { duration: 650, easing: "ease-out" });
  }
  return true;
}
