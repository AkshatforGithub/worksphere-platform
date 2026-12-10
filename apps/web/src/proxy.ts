/**
 * Proxy (formerly "middleware"): runs before any page, server action or route
 * handler.
 *
 * 1. Keeps the session alive: when the access token is missing, expired or
 *    about to expire and a refresh token is present, it gets new tokens from
 *    the API, hands them to this request and sets them on the browser.
 * 2. Routes optimistically:
 *    - no valid session            → /login?next=<path>  (JSON 401 for /api/*)
 *    - signed in, role not allowed → /forbidden          (JSON 403 for /api/*)
 *    - signed in, opens /login or / → the role's home page
 *
 * This is a fast first line only. The API checks the token, session, role and
 * organization again on every call, so a bypass here can't expose data.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyAccessToken, type AccessClaims } from "@/lib/auth/access-token";
import { canAccess, homeFor, isPublicPath } from "@/lib/auth/access";
import { ACCESS_COOKIE, getJwtSecret, REFRESH_COOKIE, REFRESH_EARLY_SECONDS } from "@/lib/auth/config";
import { ApiError } from "@/server/api/client-core";
import { refreshTokens, writeTokenCookies, type TokenPair } from "@/server/auth/tokens";

type Session = { claims: AccessClaims | null; renewed: TokenPair | null; ended: boolean };

async function resolveSession(request: NextRequest): Promise<Session> {
  const secret = getJwtSecret();
  const now = Date.now();
  const claims = await verifyAccessToken(request.cookies.get(ACCESS_COOKIE)?.value, secret, now);
  const fresh = claims && claims.exp * 1000 - now > REFRESH_EARLY_SECONDS * 1000;
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;
  if (fresh || !refreshToken) return { claims, renewed: null, ended: !claims && request.cookies.has(ACCESS_COOKIE) };

  try {
    const renewed = await refreshTokens(refreshToken, { forwardedFor: request.headers.get("x-forwarded-for"), userAgent: request.headers.get("user-agent") });
    if (!renewed) return { claims: null, renewed: null, ended: true };
    return { claims: await verifyAccessToken(renewed.accessToken, secret), renewed, ended: false };
  } catch (err) {
    // API unreachable: keep a still-valid token; otherwise treat as signed out for now (cookies kept).
    if (err instanceof ApiError) return { claims, renewed: null, ended: false };
    throw err;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const { claims, renewed, ended } = await resolveSession(request);

  /** Applies the session outcome to whatever response we return. */
  const finish = (res: NextResponse) => {
    if (renewed) writeTokenCookies(res.cookies, renewed);
    if (ended) {
      res.cookies.delete(ACCESS_COOKIE);
      res.cookies.delete(REFRESH_COOKIE);
    }
    return res;
  };
  /** Continues to the page, which reads the renewed token from the request's cookies. */
  const pass = () => {
    if (renewed) {
      request.cookies.set(ACCESS_COOKIE, renewed.accessToken);
      request.cookies.set(REFRESH_COOKIE, renewed.refreshToken);
      return finish(NextResponse.next({ request: { headers: request.headers } }));
    }
    return finish(NextResponse.next());
  };
  const go = (path: string) => finish(NextResponse.redirect(new URL(path, request.url)));

  if (pathname === "/") return go(claims ? homeFor(claims.role) : "/login");

  if (isPublicPath(pathname)) {
    if (claims && pathname === "/login") return go(homeFor(claims.role));
    return pass();
  }

  // API callers get a JSON status, not an HTML redirect.
  const isApi = pathname.startsWith("/api/");

  if (!claims) {
    if (isApi) return finish(NextResponse.json({ error: { code: "UNAUTHENTICATED", message: "Sign in first." } }, { status: 401 }));
    const login = new URL("/login", request.url);
    login.searchParams.set("next", `${pathname}${search}`);
    return finish(NextResponse.redirect(login));
  }

  if (!canAccess(claims.role, pathname)) {
    if (isApi) return finish(NextResponse.json({ error: { code: "FORBIDDEN", message: "Not allowed." } }, { status: 403 }));
    return go("/forbidden");
  }

  return pass();
}

export const config = {
  // Skip Next internals and static files (anything with a file extension).
  matcher: ["/((?!_next/static|_next/image|.*\\.[\\w]+$).*)"],
};
