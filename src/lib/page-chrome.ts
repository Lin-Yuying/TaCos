/** One left edge for every page: titles, toolbars and list rows share the workspace gutter. */
export const PAGE_LEFT = "pl-[var(--page-gutter,24px)]";

/** Right gutter inside the workspace card. */
export const PAGE_RIGHT = "pr-[var(--page-gutter,24px)]";

/** Title bars retain their compact insets independently from the body. */
export const HEADER_INSET = "px-6 max-[600px]:px-4";

/** One height for every page title bar, whatever sits in it. */
export const PAGE_HEADER = `flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border py-2 ${HEADER_INSET}`;

/** The title inside a PAGE_HEADER. */
export const PAGE_TITLE = "min-w-0 truncate text-prose font-semibold tracking-[-0.014em]";

/** Shared by page title bars, filter toolbars, and list/board body rows. */
export const PAGE_INSET = `${PAGE_LEFT} ${PAGE_RIGHT}`;
export const PROJECT_TAB_INSET = `${PAGE_INSET} pt-6`;

/** Inner page margins keep the existing full-width canvas and scale down in a side pane. */
export const READING_PAGE_STYLE = {
  paddingInline: "var(--page-gutter, 48px)",
  paddingBlockEnd: "clamp(20px, 4.5cqw, 48px)",
} as const;

/** Board view: same left edge, minimal right pad so columns use the card width. */
export const FAVORITE_COLOR = "#e89a18";

/** A small neutral tag: role, state, or a short fact about a row. */
export const BADGE = "inline-flex h-[19px] shrink-0 items-center whitespace-nowrap rounded-[5px] bg-elevated px-1.5 text-caption font-medium tabular-nums text-muted";

export const BADGE_GREEN = `${BADGE} !bg-[#e7f4ee] !text-[#17694a]`;
export const BADGE_ORANGE = `${BADGE} !bg-[#fdf1e0] !text-[#955006]`;

export const PAGE_BOARD = `${PAGE_LEFT} ${PAGE_RIGHT} py-3`;

// One control vocabulary, taken from the design canvas: 8px corners, 30px buttons, 26px chips.
const CONTROL = "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap transition-[color,background-color,border-color,opacity,box-shadow,scale] duration-120 ease-out active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";
export const BTN = `${CONTROL} h-[30px] rounded-lg border border-border bg-bg px-2.5 text-small text-text hover:bg-active`;
export const BTN_PRIMARY = `${CONTROL} h-[30px] rounded-lg border border-accent bg-accent px-2.5 text-small font-medium text-white hover:border-accent-hover hover:bg-accent-hover`;
export const BTN_GHOST = `${CONTROL} h-[30px] rounded-lg px-2.5 text-small text-muted hover:bg-elevated hover:text-text`;
export const ICON_BTN = "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out active:enabled:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-50 size-[30px] rounded-lg text-muted hover:bg-elevated hover:text-text";
export const CHIP = `${CONTROL} h-[26px] rounded-[7px] border border-border bg-bg px-2 text-small text-muted hover:bg-active hover:text-text`;
export const SEARCH_FIELD = "search-field flex h-[30px] min-w-0 items-center gap-[7px] rounded-lg border border-border bg-bg px-2.5 text-small text-muted transition-[border-color,box-shadow] duration-150 ease-out focus-within:border-border-strong focus-within:shadow-[0_0_0_3px_var(--color-active)]";
// Project task/document tabs keep matching toolbar anchors when switching tabs.
export const PROJECT_TOOLBAR_TITLE = "mr-1.5 flex min-w-0 shrink-0 items-center gap-2 @min-[860px]:min-w-[120px]";
export const PROJECT_TOOLBAR_SEARCH = `${SEARCH_FIELD} !h-[34px] w-[clamp(118px,23cqw,240px)] min-w-0`;
export const SEGMENTED = "inline-flex shrink-0 gap-px rounded-lg bg-elevated p-0.5";
export const segment = (on: boolean) => `inline-flex h-[26px] items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-[9px] text-small transition-[color,background-color,box-shadow,scale] duration-150 ease-out active:enabled:scale-[0.97] ${on ? "bg-bg text-text shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-muted hover:text-text"}`;
export const vtab = (on: boolean) => `inline-flex h-[26px] items-center gap-[5px] whitespace-nowrap rounded-md px-2 text-small transition-colors ${on ? "bg-elevated font-medium text-text" : "text-muted hover:bg-elevated hover:text-text"}`;
export const KBD = "rounded border border-border-strong bg-bg px-1 text-caption text-muted";

// List vocabulary: proximity-first borderless rounded rows inside a crisp outer card.
export const LINE_NO_DIVIDER = "flex min-h-10 items-center gap-2.5 rounded-[9px] px-3.5 py-2 text-body transition-colors hover:bg-surface";
export const LINE = LINE_NO_DIVIDER;
export const LINE_SUB = "text-meta text-faint";
export const BOX = "rounded-xl border border-border bg-bg p-1.5 space-y-0.5";
export const NARROW_PAGE = `mx-auto flex w-full flex-col gap-7 pb-10 pt-6 ${PAGE_INSET}`;
export const SEC = "flex flex-col gap-2";
export const SEC_TITLE = "text-small font-semibold text-muted";
export const FILTER_BAR = `flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-border py-1 ${PAGE_INSET}`;
export const PAGE_HINT = `shrink-0 border-b border-border-soft py-2.5 text-small text-faint ${PAGE_INSET}`;

// Settings pages sit beside the settings navigation: left-aligned, title in the scroll area.
export const SETTINGS_SCROLL = "min-h-0 min-w-0 flex-1 overflow-auto";
export const SETTINGS_PAGE = "space-y-8 px-8 pb-12 pt-7";
export const SETTINGS_TITLE = "text-title font-semibold";

// Sign-in, registration, onboarding and invite screens: one card centered on the surface color.
export const GATE = "flex h-full justify-center overflow-auto bg-surface p-6 [align-items:safe_center]";
export const GATE_CARD = "flex w-full max-w-[380px] flex-col gap-4 rounded-[14px] border border-border bg-bg p-7";
export const GATE_INPUT = "h-9 w-full rounded-[9px] border border-border bg-bg px-3 text-body text-text placeholder:text-faint focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)] focus:outline-none aria-[invalid=true]:border-danger aria-[invalid=true]:shadow-[0_0_0_3px_rgba(217,48,37,0.08)]";
// design-final p18: the sign-in family of cards.
export const GATE_TITLE = "text-heading font-semibold text-text";
export const GATE_TEXT = "text-body leading-relaxed text-muted";
export const GATE_LABEL = "mb-1.5 block text-small text-muted";
/** The card's main action: full width, white with a border. */
export const GATE_BTN = "inline-flex h-9 w-full items-center justify-center rounded-[9px] border border-border-strong bg-bg text-body font-medium text-text transition-[color,background-color,border-color,scale] duration-120 ease-out hover:bg-active active:enabled:scale-[0.98] disabled:opacity-40";
/** A smaller bordered action at the right of the card's last row. */
export const GATE_SMALL_BTN = "inline-flex h-[30px] shrink-0 items-center justify-center rounded-lg border border-border-strong bg-bg px-3 text-small font-medium text-text transition-[color,background-color,border-color,scale] duration-120 ease-out hover:bg-active active:enabled:scale-[0.98] disabled:opacity-40";
/** Footer links: dark text over a thin underline. */
export const GATE_LINK = "border-b border-text/50 font-medium text-text transition-colors hover:border-text";
