import { Pin } from "lucide-react";
import { FAVORITE_COLOR } from "@/lib/page-chrome";

export function PinnedIcon({ size = 11, className, label }: {
  size?: number;
  className?: string;
  label?: string;
}) {
  return <Pin size={size} color={FAVORITE_COLOR} fill={FAVORITE_COLOR} strokeWidth={1.8}
    className={`rotate-45 ${className ?? ""}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={!label || undefined} />;
}
