import { NextResponse, type NextRequest } from "next/server";

// Mirrors DEVICE_COOKIE in src/lib/auth.ts. Minted here because a render cannot
// set cookies, and the account-switcher needs every browser to carry an id.
const DEVICE_COOKIE = "tacos_device";
const VALID_DEVICE_ID = /^[0-9a-f]{32,64}$/;

function isSecureRequest(request: NextRequest): boolean {
  if (process.env.TACOS_COOKIE_SECURE === "1") return true;
  if (process.env.TACOS_COOKIE_SECURE === "0") return false;
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return proto === "https" || request.nextUrl.protocol === "https:";
}

export function middleware(request: NextRequest) {
  const response = NextResponse.next();
  const existing = request.cookies.get(DEVICE_COOKIE)?.value;
  if (!existing || !VALID_DEVICE_ID.test(existing)) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    response.cookies.set(DEVICE_COOKIE, id, {
      httpOnly: true,
      sameSite: "lax",
      secure: isSecureRequest(request),
      path: "/",
      maxAge: 60 * 60 * 24 * 730,
    });
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|brand/).*)"],
};
