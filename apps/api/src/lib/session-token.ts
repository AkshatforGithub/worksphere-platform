/**
 * Verifies the session token issued at sign-in: base64url(payload).base64url(HMAC-SHA256).
 * Same format the web app uses, so both sides agree on who the caller is.
 * Replaced by short-lived JWT access tokens in Assessment 04.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const payloadSchema = z.object({
  sub: z.string().min(1),
  role: z.enum(["platform_admin", "org_owner", "project_manager", "member"]),
  orgId: z.string().min(1).nullable(),
  exp: z.number().int(),
});
export type SessionPayload = z.infer<typeof payloadSchema>;

const sign = (data: string, secret: string) => createHmac("sha256", secret).update(data).digest("base64url");

export function signSession(payload: SessionPayload, secret: string): string {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${data}.${sign(data, secret)}`;
}

export function verifySession(token: string | undefined, secret: string, now = Date.now()): SessionPayload | null {
  if (!token) return null;
  const [data, sig, extra] = token.split(".");
  if (!data || !sig || extra !== undefined) return null;
  const expected = Buffer.from(sign(data, secret));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const parsed = payloadSchema.safeParse(JSON.parse(Buffer.from(data, "base64url").toString("utf8")));
    if (!parsed.success || parsed.data.exp * 1000 <= now) return null;
    return parsed.data;
  } catch {
    return null;
  }
}
