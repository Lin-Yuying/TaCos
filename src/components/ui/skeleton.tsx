const BAR = "block h-3 animate-pulse rounded bg-elevated motion-reduce:animate-none";
const TITLE_BAR = "block h-4 animate-pulse rounded bg-elevated motion-reduce:animate-none";
const ACTION_BAR =
  "ml-auto block h-[30px] w-[94px] animate-pulse rounded-lg bg-elevated motion-reduce:animate-none";
// The task rows, widest to shortest, in the order the canvas draws them.
const ROW_WIDTHS = ["52%", "40%", "59%", "34%", "28%", "55%"];
const GROUP_TWO = ["46%", "56%", "32%", "49%", "37%"];
const DOT = "block size-3.5 shrink-0 animate-pulse rounded-full bg-elevated motion-reduce:animate-none";
const DOC_WIDTHS = ["40%", "92%", "86%", "70%", "30%", "90%", "64%"];

// Server-safe Suspense fallbacks: no hooks and no translated text. The page header is a
// skeleton too — the same fallback serves every list, so it cannot know the page's title.
// Title and primary action sit where the real ones do (52px header, one toolbar row).
export function ListSkeleton() {
  return (
    <div aria-busy="true" className="min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-[52px] items-center gap-2.5 border-b border-border px-5 py-2">
        <span className={`${TITLE_BAR} w-16`} />
        <span className={ACTION_BAR} />
      </div>
      <div className="flex h-10 items-center gap-1.5 border-b border-border px-5">
        <span className={`${BAR} w-16`} />
        <span className={`${BAR} w-16`} />
      </div>
      {/* design-final p19/01: two groups, each a dot and a short label, then rows of a status dot,
          an id, a title of varied length and a date at the right; no lines between rows. */}
      <div className="pt-3">
        {[ROW_WIDTHS.slice(0, 4), ROW_WIDTHS.slice(0, 5)].map((rows, group) => (
          <div key={group} className={group ? "pt-1.5" : ""}>
            <div className="flex h-[34px] items-center gap-2 px-5">
              <span className={`${DOT}`} />
              <span className={`${BAR} w-[84px]`} />
            </div>
            {rows.map((width, row) => (
              <div key={`${group}-${row}`} className="flex h-10 items-center gap-0 px-5">
                <span className={DOT} />
                <span className={`${BAR} ml-3 w-[52px]`} />
                <span className="ml-8 min-w-0 flex-1"><span className={BAR} style={{ width: group ? GROUP_TWO[row] : width }} /></span>
                <span className={`${BAR} w-10`} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// The document page: 52px header with its title, then the writing column. The canvas has no
// action in this header, so neither does the skeleton.
export function DocSkeleton() {
  return (
    <div aria-busy="true" className="min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-[52px] items-center gap-2.5 border-b border-border px-5 py-2">
        <span className={`${TITLE_BAR} w-16`} />
      </div>
      <div className="mx-auto flex max-w-[720px] flex-col gap-3 px-5 py-7">
        {DOC_WIDTHS.map((width) => <span key={width} className={BAR} style={{ width }} />)}
      </div>
    </div>
  );
}
