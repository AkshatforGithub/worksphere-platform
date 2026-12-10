/**
 * Checks the API's access tokens (HS256 JWTs) locally, so the proxy can route
 * without a network call. Only a fast first check: the API verifies the token
 * again, plus the session and membership, on every request.
 */
import { jwtVerify } from "jose";
import { z } from "zod";
import { ROLES } from "./roles";

const claimsSchema = z.object({
  sub: z.string().min(1),
  sid: z.string().min(1),
  role: z.enum(ROLES),
  orgId: z.string().min(1).nullable(),
  exp: z.number().int().positive(),
});
export type AccessClaims = z.infer<typeof claimsSchema>;

/** The claims when the token is correctly signed, for this app and not expired; otherwise null. Never throws. */
export async function verifyAccessToken(token: string | undefined | null, secret: string, now = Date.now()): Promise<AccessClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"],
      issuer: "worksphere-api",
      audience: "worksphere",
      currentDate: new Date(now),
    });
    const parsed = claimsSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
