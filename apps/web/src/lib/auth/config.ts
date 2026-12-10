/**
 * Cookie names and the token secret. Both cookies are httpOnly: page scripts
 * can never read the tokens.
 *
 * - ws_access: the API's 15-minute access token (sent on every request).
 * - ws_refresh: the long-lived refresh token, used only by the proxy to get a
 *   new access token.
 */
export const ACCESS_COOKIE = "ws_access";
export const REFRESH_COOKIE = "ws_refresh";
/** Refresh this long before the access token expires, so a page never starts with one about to lapse. */
export const REFRESH_EARLY_SECONDS = 60;

/**
 * Reads the secret the API signs access tokens with. Fails loudly instead of
 * falling back to a default, so a missing secret can't produce forgeable tokens.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET is missing or shorter than 32 characters. Copy .env.example to .env.local.");
  }
  return secret;
}

export const cookieOptions = (expires: Date) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  expires,
});
