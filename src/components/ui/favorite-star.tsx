"use client";

import { Star } from "lucide-react";
import { useT } from "@/components/i18n-context";
import { FAVORITE_COLOR, ICON_BTN } from "@/lib/page-chrome";

export function FavoriteStar({ kind, favorite, disabled, onToggle }: {
  kind: "doc" | "task";
  favorite: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  const label = t(favorite ? "Remove from favorites" : "Add to favorites");
  const state = favorite ? "on" : "off";
  return <button type="button"
    data-doc-favorite={kind === "doc" ? state : undefined}
    data-task-favorite={kind === "task" ? state : undefined}
    aria-pressed={favorite} aria-label={label} title={label}
    disabled={disabled} onClick={onToggle}
    className={`${ICON_BTN} !size-7 shrink-0 self-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring`}>
    <Star size={15} color={favorite ? FAVORITE_COLOR : undefined} fill={favorite ? FAVORITE_COLOR : "none"} aria-hidden />
  </button>;
}
