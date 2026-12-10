/** Signs access tokens like the API does, with the test secret. */
import { SignJWT } from "jose";

export async function signTestAccessToken(claims: { sub: string; role: string; orgId: string | null; sid?: string }, expiresIn: string | number = "10m") {
  return new SignJWT({ sid: claims.sid ?? `ses_test_${claims.sub}`, role: claims.role, orgId: claims.orgId })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.sub)
    .setIssuer("worksphere-api")
    .setAudience("worksphere")
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
}
