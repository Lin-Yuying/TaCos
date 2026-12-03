import { useT } from "@/components/i18n-context";
import { PRIORITY_META, STATUS_META, type Priority, type Status } from "@/lib/constants";

import { priorityGlyphParts } from "@/lib/ui/task-chip";

export { PRIORITY_META, STATUS_META };

export function OtterMark({ className }: { className?: string }) {
  return <img src="/brand/otter-line.png" alt="" aria-hidden draggable={false} className={className} />;
}

// Workspace avatar: the user's uploaded square image, or the otter by default.
export function WorkspaceMark({ icon, className }: { icon?: string | null; className?: string }) {
  if (!icon) return <OtterMark className={className} />;
  return <img src={icon} alt="" aria-hidden draggable={false} className={`rounded-md object-cover ${className ?? ""}`} />;
}

export function StatusIcon({ status, size = 14 }: { status: Status; size?: number }) {
  const { color } = STATUS_META[status];
  if (status === "todo") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="5.5" fill="none" stroke={color} strokeWidth="1.5" />
      </svg>
    );
  }
  if (status === "in_progress") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
        <path d="M8 8 L8 2.5 A5.5 5.5 0 0 1 13.5 8 Z" fill={color} />
        <circle cx="8" cy="8" r="5.5" fill="none" stroke={color} strokeWidth="1.5" opacity="0.55" />
      </svg>
    );
  }
  if (status === "done") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="7" fill={color} />
        <path
          d="M4.8 8.3 L7 10.4 L11.2 5.8"
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="7" fill={color} />
      <path
        d="M5.5 5.5 L10.5 10.5 M10.5 5.5 L5.5 10.5"
        stroke="#ffffff"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

// Isometric cube: a rounded hexagon with the three edges that meet at the near
// corner, drawn as one weight so the icon reads the same at 14px and at 40px.
// A project that has been given an emoji draws that instead, in the same box.
export function ProjectIcon({
  color,
  icon,
  size = 14,
}: {
  color: string;
  icon?: string | null;
  size?: number;
}) {
  if (icon) {
    return (
      <span
        aria-hidden
        className="inline-flex shrink-0 items-center justify-center leading-none"
        style={{ width: size, height: size, fontSize: Math.round(size * 0.95) }}
      >
        {icon}
      </span>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <g
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6.92 2.13Q8 1.5 9.08 2.13L12.55 4.13Q13.63 4.75 13.63 6L13.63 10Q13.63 11.25 12.55 11.88L9.08 13.88Q8 14.5 6.92 13.88L3.45 11.88Q2.37 11.25 2.37 10L2.37 6Q2.37 4.75 3.45 4.12Z" />
        <path d="M2.37 4.75 8 8 13.63 4.75M8 8v6.5" />
      </g>
    </svg>
  );
}

export function PriorityIcon({ priority, size = 14 }: { priority: Priority; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden>
      {priorityGlyphParts(priority).map(({ tag: Part, attrs }, index) => <Part key={index} {...attrs} />)}
    </svg>
  );
}

export function LabelPill({
  name,
  color,
  small,
  maxWidth,
  title,
}: {
  name: string;
  color: string;
  small?: boolean;
  maxWidth?: number;
  title?: string;
}) {
  return (
    <span
      title={title ?? (maxWidth ? name : undefined)}
      className={`inline-flex ${maxWidth ? "min-w-0 shrink" : "shrink-0"} items-center rounded-full ${small ? "px-1.5 text-caption" : "px-2 text-caption"} font-medium leading-4`}
      style={{
        backgroundColor: `${color}1f`,
        color: `color-mix(in srgb, ${color} 62%, #1a1a1a)`,
        maxWidth: maxWidth ? `${maxWidth}px` : undefined,
      }}
    >
      {maxWidth ? <span className="min-w-0 truncate">{name}</span> : name}
    </span>
  );
}

export function ViaBadge({ via }: { via: "web" | "api" | "mcp" }) {
  const t = useT();
  if (via === "web") return null;
  const color = via === "mcp" ? "#7c3aed" : "#4f46e5";
  const label = via === "mcp" ? t("Created by MCP agent") : t("Created via API agent");
  return (
    <span
      title={label}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
      aria-label={label}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" aria-hidden>
        <path d="M12 2 4 7v10l8 5 8-5V7l-8-5z" strokeLinejoin="round" />
        <path d="M12 8.5 8.5 10.5v4L12 16.5l3.5-2v-4L12 8.5z" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
