export function publicEntityOrigin(): string | undefined {
  const value = process.env.TACOS_PUBLIC_ORIGIN?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && url.pathname === "/" &&
        !url.username && !url.password && !url.search && !url.hash) return url.origin;
  } catch {
    // Invalid deployment config falls back to the current browser address.
  }
  return undefined;
}
