"use client";

import { useRef, useState } from "react";
import { Image as ImageIcon, Upload } from "lucide-react";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { saveProjectCover } from "@/app/project-overview-actions";
import { PROJECT_COVER_MAX_BYTES, PROJECT_COVER_PRESETS, type ProjectCover, type ProjectCoverPreset } from "@/lib/project-overview-details";

export function ProjectOverviewCover({ workspaceId, projectId, savedCover, canEdit }: {
  workspaceId: string; projectId: string; savedCover: ProjectCover | null; canEdit: boolean;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [optimistic, setOptimistic] = useState<{ base: ProjectCover | null; cover: ProjectCover | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cover = optimistic && optimistic.base?.version === savedCover?.version ? optimistic.cover : savedCover;
  const preset = cover?.preset ? PROJECT_COVER_PRESETS[cover.preset] : undefined;
  const url = cover ? `/api/internal/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/cover?v=${encodeURIComponent(cover.version)}` : "";

  async function save(mode: "preset" | "upload" | "remove", value?: ProjectCoverPreset | File) {
    if (!canEdit || busy) return;
    setError(null);
    if (value instanceof File && value.size > PROJECT_COVER_MAX_BYTES) {
      setError("Cover images must be 4 MB or smaller.");
      return;
    }
    setBusy(true);
    const form = new FormData();
    form.set("mode", mode);
    if (typeof value === "string") form.set("preset", value);
    if (value instanceof File) form.set("image", value);
    try {
      const result = await saveProjectCover(workspaceId, projectId, form);
      if (result.ok) setOptimistic({ base: savedCover, cover: result.data });
      else setError(result.error);
    } catch { setError("Could not save. Retry."); }
    finally { setBusy(false); }
  }

  if (!cover && !canEdit) return null;
  const label = t(cover ? "Change cover" : "Add cover");
  const picker = canEdit && <Menu ariaLabel={label} width={192} align={cover ? "right" : "left"}
    triggerClassName={cover
      ? "flex h-7 items-center gap-1 rounded-md bg-overlay px-2 text-small text-text shadow-sm hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      : "inline-flex items-center gap-1 rounded px-1 py-0.5 text-small text-muted hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"}
    trigger={<><ImageIcon size={13} aria-hidden />{label}</>}>
    {(close) => <>
      {(Object.entries(PROJECT_COVER_PRESETS) as [ProjectCoverPreset, typeof PROJECT_COVER_PRESETS[ProjectCoverPreset]][]).map(([id, info]) => (
        <MenuItem key={id} active={cover?.preset === id} disabled={busy} onSelect={() => { close(); void save("preset", id); }}>
          <span aria-hidden className="h-4 w-7 shrink-0 rounded" style={{ background: info.background }} />{t(info.label)}
        </MenuItem>
      ))}
      <div className="my-1 border-t border-border" />
      <MenuItem disabled={busy} onSelect={() => { close(); input.current?.click(); }}><Upload size={13} aria-hidden />{t("Upload cover")}</MenuItem>
    </>}
  </Menu>;

  return (
    // design-final p03 draws no cover: without one, "Add cover" waits in the page's top padding,
    // out of the column's flow, and shows on hover.
    <div className={cover ? "group/cover" : "group/cover absolute inset-x-14 top-0.5 z-10 h-6 max-[600px]:hidden [@media(hover:none)]:hidden"} data-testid="project-cover-slot">
      {canEdit && <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void save("upload", file);
        }} />}
      {cover ? (
        <div data-testid="project-cover" data-cover-preset={cover.preset ?? undefined}
          className="group relative h-40 overflow-hidden rounded-lg bg-elevated @max-[540px]:h-28"
          style={preset ? { background: preset.background } : undefined}>
          {/* eslint-disable-next-line @next/next/no-img-element -- authenticated project cover, served by this app */}
          {!preset && <img src={url} alt="" className="h-full w-full object-cover" />}
          {canEdit && (
            <div className="absolute right-2 top-2 flex flex-wrap justify-end gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
              {picker}
              <button type="button" disabled={busy} onClick={() => void save("remove")}
                className="h-7 rounded-md bg-overlay px-2 text-small text-muted shadow-sm hover:bg-elevated hover:text-danger disabled:opacity-50">
                {t("Remove cover")}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="px-1 opacity-0 transition-opacity group-hover/cover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100">
          {picker}
        </div>
      )}
      {busy && <p role="status" className="pt-1 text-small text-muted">{t("Saving…")}</p>}
      {error && <p role="alert" className="pt-1 text-small text-danger">{t(error).replace(/(\d) (MB|KB|GB)\b/g, "$1\u00A0$2")}</p>}
    </div>
  );
}
