/**
 * Proxy (formerly "middleware"): an optimistic gate that runs before any page renders.
 *
 * - no valid session            → /login?next=<path>
 * - signed in, role not allowed → /forbidden
 * - signed in, opens /login or / → the role's home page
 *
 * This is a fast first line only. Every page and server action re-verifies the
 * session and role on the server (`src/server/auth/session.ts`), so a bug or a
 * bypass here can't expose data.
 */
import { NextResponse, type NextRequest } from "next/server";
import { canAccess, homeFor, isPublicPath } from "@/lib/auth/access";
import { getSessionSecret, SESSION_COOKIE } from "@/lib/auth/config";
import { verifySession } from "@/lib/auth/session-token";

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const session = await verifySession(request.cookies.get(SESSION_COOKIE)?.value, getSessionSecret());

  if (pathname === "/") {
    return NextResponse.redirect(new URL(session ? homeFor(session.role) : "/login", request.url));
  }

  if (isPublicPath(pathname)) {
    if (session && pathname === "/login") {
      return NextResponse.redirect(new URL(homeFor(session.role), request.url));
    }
    return NextResponse.next();
  }

  // API callers get a JSON status, not an HTML redirect.
  const isApi = pathname.startsWith("/api/");

  if (!session) {
    if (isApi) return NextResponse.json({ error: { code: "UNAUTHENTICATED", message: "Sign in first." } }, { status: 401 });
    const login = new URL("/login", request.url);
    login.searchParams.set("next", `${pathname}${search}`);
    const res = NextResponse.redirect(login);
    // Clear an invalid/expired cookie so the browser stops sending it.
    if (request.cookies.has(SESSION_COOKIE)) res.cookies.delete(SESSION_COOKIE);
    return res;
  }

  if (!canAccess(session.role, pathname)) {
    if (isApi) return NextResponse.json({ error: { code: "FORBIDDEN", message: "Not allowed." } }, { status: 403 });
    return NextResponse.redirect(new URL("/forbidden", request.url));
  }

  return NextResponse.next();
}

export const config = {
  // Skip Next internals and static files (anything with a file extension).
  matcher: ["/((?!_next/static|_next/image|.*\\.[\\w]+$).*)"],
};
