import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionSecretFrom, verifySessionValue } from "./lib/session";

/**
 * Default-deny authentication gate (FR-A1).
 *
 * Everything under the matcher requires a valid session; the short allow-list
 * below is the complete set of public surfaces. Written this way round on
 * purpose — a new route is protected by default, and exposing one is a
 * deliberate edit to this file rather than an omission somewhere else.
 *
 * Runs on the Edge runtime, so it uses only `lib/session` (Web Crypto, no Node
 * built-ins) and shares one verification code path with the Node routes.
 */

const PUBLIC_PATHS = new Set([
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/api/auth/login",
  "/api/auth/signup",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/health",
]);

function isPublic(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true;
  // Capture URLs must stay open: they are the product.
  if (pathname === "/h" || pathname.startsWith("/h/")) return true;
  return false;
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  if (isPublic(pathname)) return NextResponse.next();

  /*
   * API keys are verified in the Node layer, not here.
   *
   * Middleware runs on the Edge runtime and cannot reach SQLite, so it has no
   * way to check a key. Requests carrying a bearer credential are therefore
   * passed through to the route handler, which resolves and authorises them via
   * `lib/authz`. This grants nothing on its own: an invalid or revoked key still
   * gets 401, just from the layer that can actually tell.
   */
  const authorization = request.headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    return NextResponse.next();
  }

  const secret = sessionSecretFrom(
    process.env.ADMIN_TOKEN ?? "dev-token-change-me",
    process.env.SESSION_SECRET,
  );
  const { valid } = await verifySessionValue(request.cookies.get(SESSION_COOKIE)?.value, secret);

  if (valid) return NextResponse.next();

  // API callers get a status they can act on; humans get sent to the sign-in
  // page with a return path so they land where they were headed.
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const loginUrl = new URL("/login", request.url);
  if (pathname !== "/") loginUrl.searchParams.set("next", pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    /*
     * Match everything except Next's own static output and public assets.
     * Those carry no captured data and excluding them keeps middleware off the
     * asset path entirely.
     */
    "/((?!_next/static|_next/image|favicon.ico|fonts/|icon.svg|robots.txt).*)",
  ],
};
