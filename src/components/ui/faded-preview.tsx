"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

// The preview stays useful for a short note. Fade only when there is actually more
// below the fold, and hide its controls from focus until it is expanded.
export function FadedPreview({ children, folded, height, className = "" }: {
  children: ReactNode; folded: boolean; height: number; className?: string;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node || !folded) return;
    const measure = () => setOverflow(node.scrollHeight > height + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [folded, height, children]);
  return <div data-faded-preview={folded ? "" : undefined} data-preview-fades={folded && overflow ? "" : undefined}
    inert={folded || undefined} aria-hidden={folded || undefined}
    style={folded ? { maxHeight: height, maskImage: overflow ? "linear-gradient(to bottom, black 38%, transparent 100%)" : undefined } : undefined}
    className={`${folded ? "overflow-hidden" : ""} ${className}`}>
    <div ref={content} className="flow-root">{children}</div>
  </div>;
}
