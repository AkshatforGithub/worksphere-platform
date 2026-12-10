export const SESSION_COOKIE = "ws_session";
/** Demo sessions last 8 hours. Assessment 04 moves to short-lived access tokens + refresh rotation. */
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

/**
 * Reads the signing secret. Fails loudly instead of falling back to a default,
 * so a missing secret can never silently produce forgeable sessions.
 */
export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET is missing or shorter than 32 characters. Copy .env.example to .env.local.");
  }
  return secret;
}
