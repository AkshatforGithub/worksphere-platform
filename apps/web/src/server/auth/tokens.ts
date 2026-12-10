/**
 * Exchanging a refresh token for new tokens, and writing both cookies. Used by
 * the proxy (silent refresh) and by sign-in. No "server-only" marker: the proxy
 * imports it too.
 */
import { ACCESS_COOKIE, cookieOptions, REFRESH_COOKIE } from "@/lib/auth/config";
import type { Role } from "@/lib/auth/roles";
import { api, ApiError } from "@/server/api/client-core";

export type TokenPair = {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  user: { id: string; role: Role; orgId: string | null };
};

type CookieWriter = { set: (name: string, value: string, options: ReturnType<typeof cookieOptions>) => unknown };

export function writeTokenCookies(cookies: CookieWriter, tokens: TokenPair) {
  // The access cookie lives as long as the refresh token so the proxy can see it lapse and refresh it.
  cookies.set(ACCESS_COOKIE, tokens.accessToken, cookieOptions(new Date(tokens.refreshTokenExpiresAt)));
  cookies.set(REFRESH_COOKIE, tokens.refreshToken, cookieOptions(new Date(tokens.refreshTokenExpiresAt)));
}

/** New tokens for a refresh token, or null when the session has ended. Throws ApiError if the API is down. */
export async function refreshTokens(refreshToken: string, client: { forwardedFor?: string | null; userAgent?: string | null } = {}): Promise<TokenPair | null> {
  try {
    const { data } = await api<{ data: TokenPair }>("/auth/refresh", { method: "POST", body: { refreshToken }, client });
    return data;
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 400)) return null;
    throw err;
  }
}
