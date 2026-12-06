"use client";
import { OptionSearch,matchesOption } from "@/components/ui/option-search";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Lock, Users } from "lucide-react";
import { useUI } from "@/components/ui-context";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { MenuItem } from "@/components/menu";
import { AssigneeAvatar } from "@/components/issue-table";
import { useT } from "@/components/i18n-context";
import { listPageAccessAction, setPageMemberLevelAction, setPageShareLevelAction } from "@/app/pages-actions";
import type { Member } from "@/lib/issues";

import { PAGE_LEVELS, type PageLevel } from "@/lib/page-level";

const LEVEL_LABEL: Record<PageLevel, string> = {
  view: "Can view",
  comment: "Can comment",
  edit: "Can edit",
};

function LevelSelect({
  value,
  label,
  extra,
  onChange,
  disabled,
}: {
  disabled?:boolean;
  value: string;
  label: string;
  extra?: string;
  onChange: (next: string) => void;
}) {
  const t = useT();
  return (
    <span className="relative inline-flex shrink-0 items-center">
      <select disabled={disabled}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        className="h-[26px] rounded-[7px] px-2 appearance-none border border-border bg-bg pl-2 pr-6 text-small text-text transition-colors hover:border-border-strong"
      >
        {extra && <option value="">{extra}</option>}
        {PAGE_LEVELS.map((level) => (
          <option key={level} value={level}>
            {t(LEVEL_LABEL[level])}
          </option>
        ))}
      </select>
      <ChevronDown size={12} className="pointer-events-none absolute right-1.5 text-faint" />
    </span>
  );
}

/** What the page's owner uses to share it. Shared means every member can see it. */
// design-final p09/02: a quiet "Share" button in the document header, in both states.
const SHARE_BTN = "inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";

export function DocShareMenu({
  workspaceId,
  pageId,
  ownerId,
  shared,
  members,
  onToggleShared,
}: {
  workspaceId: string;
  pageId: string;
  ownerId: string;
  shared: boolean;
  members: Member[];
  onToggleShared: () => Promise<void>;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pinned = useRef(false);
  const hoverOpened = useRef(false);
  const [open, setOpen] = useState(false);
  const [memberQuery,setMemberQuery]=useState("");
  function cancelHover() {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  }
  useEffect(() => cancelHover, []);
  function changeOpen(next: boolean) {
    cancelHover();
    pinned.current = next;
    if (next) hoverOpened.current = false;
    setOpen(next);
  }
  function enter(event: React.PointerEvent) {
    if (event.pointerType !== "mouse") return;
    cancelHover();
    if (shared && !open) hoverTimer.current = setTimeout(() => {
      hoverOpened.current = true;
      setOpen(true);
    }, 130);
  }
  function leave(event: React.PointerEvent) {
    if (event.pointerType !== "mouse") return;
    cancelHover();
    if (open && !pinned.current) hoverTimer.current = setTimeout(() => {
      if (!pinned.current && !panel.current?.contains(document.activeElement)) setOpen(false);
    }, 210);
  }
  const {confirm}=useUI();
  const running=useRef(false);const [busy,setBusy]=useState(false);
  const [attempt,setAttempt]=useState(0);
  const [accessReady, setAccessReady] = useState(false);
  const [level, setLevel] = useState<PageLevel>("edit");
  const [people, setPeople] = useState<Record<string, PageLevel>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!shared) {
      // The next time this document is shared, wait for fresh settings.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAccessReady(false);
      return;
    }
    let live = true;
    void listPageAccessAction(workspaceId, pageId).then((result) => {
      if (!live) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLevel(result.data.level);
      setPeople(result.data.people);setAccessReady(true);setError(null);
    }).catch(()=>{if(live)setError("Could not load permissions. Retry.");});
    return () => {
      live = false;
    };
  }, [workspaceId, pageId, shared, attempt]);

  async function change(work:()=>Promise<{ok:boolean;error?:string}>,done?:()=>void,confirmChange=true){if(running.current)return;running.current=true;setBusy(true);try{if(confirmChange&&!await confirm(t("Change permissions for this document and all its children?"),{ action: t("Change permissions"), tone: "primary" }))return;const result=await work();if(!result.ok){setError(result.error??"Could not save. Retry.");return;}done?.();setError(null);}catch{setError("Could not save. Retry.");}finally{running.current=false;setBusy(false);}}
  async function changeLevel(next:PageLevel){await change(()=>setPageShareLevelAction(workspaceId,pageId,next),()=>setLevel(next));}
  async function changePerson(userId:string,next:PageLevel|null){await change(()=>setPageMemberLevelAction(workspaceId,pageId,userId,next),()=>setPeople(current=>{const rest={...current};delete rest[userId];return next?{...rest,[userId]:next}:rest;}));}

  function focusFirstPermission() {
    requestAnimationFrame(() => {
      const first = panel.current?.querySelector<HTMLElement>("select:not(:disabled)");
      (first ?? panel.current)?.focus({ preventScroll: true });
    });
  }

  // Dropdown forwards this to its underlying Menu/FocusScope. Hover must not
  // take focus from the document, while an explicit click or key press may.
  const focusOptions = {
    onOpenAutoFocus(event: Event) {
      event.preventDefault();
      if (!hoverOpened.current) focusFirstPermission();
    },
  };
  if (!shared) return (
    <button type="button" data-doc-visibility aria-label={t("Share with the workspace")}
      title={t("Share with the workspace")} aria-pressed={false} disabled={busy}
      onClick={() => void change(async () => { await onToggleShared(); return { ok: true }; }, undefined, false)}
      className={`${SHARE_BTN} disabled:opacity-50`}>
      <Users aria-hidden />{t("Share")}
    </button>
  );
  return (
    <Dropdown.Root open={open} onOpenChange={changeOpen} modal={false}>
      <span className="inline-flex shrink-0" onPointerEnter={enter} onPointerLeave={leave}>
        <Dropdown.Trigger asChild>
          <button ref={trigger} type="button" data-doc-visibility data-doc-shared aria-label={t("Shared: permissions")}
            aria-pressed={true} className={`${SHARE_BTN} data-[state=open]:bg-elevated data-[state=open]:text-text`}
            onPointerDown={(event) => {
              if (event.button === 0 && open && !pinned.current) {
                event.preventDefault();
                cancelHover();
                pinned.current = true;
                focusFirstPermission();
              }
            }}>
            <Users aria-hidden />{t("Share")}
          </button>
        </Dropdown.Trigger>
      </span>
      <Dropdown.Portal>
        <Dropdown.Content ref={panel} align="end" collisionPadding={8} sideOffset={6}
          onPointerEnter={enter} onPointerLeave={leave}
          {...focusOptions}
          onInteractOutside={(event) => {
            if (event.target instanceof Node && trigger.current?.contains(event.target)) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            if (hoverOpened.current && document.activeElement !== document.body) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === "Tab") {
              event.preventDefault();
              event.stopPropagation();
              const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>(
                'input:not(:disabled),select:not(:disabled),button:not(:disabled),[role="menuitem"]:not([data-disabled])'
              ) ?? []);
              const index = controls.indexOf(document.activeElement as HTMLElement);
              const next = controls[index + (event.shiftKey ? -1 : 1)];
              if (next) next.focus();
              else { changeOpen(false); trigger.current?.focus({ preventScroll: true }); }
            } else if (event.key !== "Escape" && (event.target as HTMLElement).closest("input,select,textarea")) {
              event.stopPropagation();
            }
          }}
          style={{ width: 320, maxWidth: "min(calc(100vw - 16px), var(--radix-dropdown-menu-content-available-width))", maxHeight: "var(--radix-dropdown-menu-content-available-height)" }}
          className="z-[80] overflow-y-auto rounded-lg border border-border bg-overlay p-1 text-body shadow-xl">
        <div data-doc-share className="text-small">
          <div className="p-2">
            <b className="font-medium text-text">{shared ? t("Shared") : t("Private")}</b>
            <p className="mt-0.5 text-muted">
              {shared ? t("Every member can see this document") : t("Only you can see this document")}
            </p>
          </div>
          <>
              <div className="flex items-center gap-2 px-2 py-0.5">
                <span className="min-w-0 flex-1 text-text">{t("Everyone")}</span>
                <LevelSelect disabled={busy || !accessReady}
                  value={level}
                  label={t("Everyone")}
                  onChange={(next) => void changeLevel(next as PageLevel)}
                />
              </div>
              <div className="my-1 h-px bg-border" />
              <div className="px-2 pb-1 pt-1 text-caption text-faint">{t("Set individually")}</div>
              {members.length > 6 && <div className="px-2 pb-1"><OptionSearch value={memberQuery} onChange={setMemberQuery} selected={Object.keys(people).length}/></div>}
              <div className="max-h-56 overflow-y-auto">
              {members
                .filter((member) => member.id !== ownerId&&matchesOption(memberQuery,member.displayName,member.username))
                .map((member) => (
                  <div key={member.id} className="flex items-center gap-2 px-2 py-0.5">
                    <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={16} />
                    <span className="min-w-0 flex-1 truncate text-text">{member.displayName}</span>
                    <LevelSelect disabled={busy || !accessReady}
                      value={people[member.id] ?? ""}
                      label={member.displayName}
                      extra={t("Same as everyone")}
                      onChange={(next) => void changePerson(member.id, (next || null) as PageLevel | null)}
                    />
                  </div>
                ))}
              </div>
          </>
          {!accessReady && !error && <p role="status" className="px-2 py-1 text-faint">{t("Loading…")}</p>}
          {error && <div className="px-2 py-1 text-small text-danger">{t(error)} <button onClick={()=>setAttempt(old=>old+1)}>{t("Retry")}</button></div>}

          <div className="my-1 h-px bg-border" />
          <MenuItem disabled={busy} onSelect={() => {
            changeOpen(false);
            void change(async () => { await onToggleShared(); return { ok: true }; }, undefined, false);
          }}><Lock size={13} aria-hidden />{t("Make private")}</MenuItem>
        </div>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
