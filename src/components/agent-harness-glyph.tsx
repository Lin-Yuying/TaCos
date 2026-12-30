"use client";

import { Sparkles, Terminal, Zap } from "lucide-react";

/** Crisp monochrome SVG glyphs for TaCos harnesses & built-in API (zero emoji). */
export function HarnessGlyph({
  engine,
  size = 12,
  className = "",
}: {
  engine: string;
  size?: number;
  className?: string;
}) {
  switch (engine) {
    case "codex":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`shrink-0 ${className}`}
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7a5 5 0 0 1 4.3 7.5M12 17a5 5 0 0 1-4.3-7.5" />
        </svg>
      );
    case "claude":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className={`shrink-0 ${className}`}
          aria-hidden="true"
        >
          <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9" />
        </svg>
      );
    case "agy":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`shrink-0 ${className}`}
          aria-hidden="true"
        >
          <path d="m12 3 8 17h-3.8l-1.8-4H9.6l-1.8 4H4L12 3Z" />
        </svg>
      );
    case "api":
      return <Zap size={size} className={`shrink-0 ${className}`} aria-hidden="true" />;
    case "proactive":
      return <Sparkles size={size} className={`shrink-0 ${className}`} aria-hidden="true" />;
    default:
      return <Terminal size={size} className={`shrink-0 ${className}`} aria-hidden="true" />;
  }
}
