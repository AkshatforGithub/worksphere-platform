/**
 * Access tokens: short-lived HS256 JWTs naming the user, their role and
 * organization at issue time, and the sign-in session they belong to. The API
 * still re-checks the session, user and membership on every request, so
 * logout and role changes take effect immediately.
 *
 * Refresh tokens: random opaque strings, stored only as SHA-256 hashes.
 */
import { createHash, randomBytes } from "node:crypto";
import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";

export const ISSUER = "worksphere-api";
export const AUDIENCE = "worksphere";
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

const claims = z.object({
  sub: z.string().min(1),
  sid: z.string().min(1),
  role: z.enum(["platform_admin", "org_owner", "project_manager", "member", "auditor"]),
  orgId: z.string().min(1).nullable(),
});
export type AccessClaims = z.infer<typeof claims>;

const keyOf = (secret: string) => new TextEncoder().encode(secret);

export async function signAccessToken(c: AccessClaims, secret: string, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const exp = iat + ACCESS_TOKEN_TTL_SECONDS;
  const token = await new SignJWT({ sid: c.sid, role: c.role, orgId: c.orgId })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(c.sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .setJti(randomBytes(12).toString("base64url"))
    .sign(keyOf(secret));
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

export type VerifyResult = { ok: true; claims: AccessClaims; expiresAt: number } | { ok: false; reason: "missing" | "expired" | "invalid" };

/** Only HS256 is accepted, so `alg: none` or algorithm swaps are rejected. */
export async function verifyAccessToken(token: string | undefined, secret: string, now = Date.now()): Promise<VerifyResult> {
  if (!token) return { ok: false, reason: "missing" };
  try {
    const { payload } = await jwtVerify(token, keyOf(secret), {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: AUDIENCE,
      currentDate: new Date(now),
    });
    const parsed = claims.safeParse(payload);
    return parsed.success ? { ok: true, claims: parsed.data, expiresAt: (payload.exp ?? 0) * 1000 } : { ok: false, reason: "invalid" };
  } catch (err) {
    return { ok: false, reason: err instanceof errors.JWTExpired ? "expired" : "invalid" };
  }
}

export const newRefreshToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
