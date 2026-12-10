import { and, eq } from "drizzle-orm";
import type { RequestHandler } from "express";
import { memberships, organizations, users } from "../db/schema.js";
import { AppError, forbidden } from "../lib/errors.js";
import type { Role } from "../lib/permissions.js";
import { verifyAccessToken } from "../lib/tokens.js";
import { findLiveSession } from "../modules/auth/repository.js";
import type { Deps, OrgUser } from "../types.js";

/**
 * Verifies the access token, then re-loads the session, user and membership:
 * a token stops working as soon as its session is revoked or the person's
 * role or organization changes, without waiting for it to expire.
 */
export function authenticate({ db, config }: Deps): RequestHandler {
  return async (req, res, next) => {
    const header = req.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    const verified = await verifyAccessToken(token, config.JWT_SECRET);
    if (!verified.ok) {
      // Tells the web app to refresh rather than sign the person out.
      if (verified.reason === "expired") res.set("www-authenticate", 'Bearer error="invalid_token", error_description="expired"');
      throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
    }
    const claims = verified.claims;

    const session = await findLiveSession(db, claims.sid, claims.sub);
    const [user] = session ? await db.select().from(users).where(eq(users.id, claims.sub)).limit(1) : [];
    if (!session || !user) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
    req.sessionId = session.id;
    req.tokenExpiresAt = verified.expiresAt;

    if (claims.role === "platform_admin") {
      if (!user.isPlatformAdmin || claims.orgId !== null) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
      req.auth = { id: user.id, name: user.name, email: user.email, role: "platform_admin", orgId: null, orgName: null };
      return next();
    }

    const [membership] = claims.orgId
      ? await db
          .select({ role: memberships.role, orgName: organizations.name })
          .from(memberships)
          .innerJoin(organizations, eq(organizations.id, memberships.orgId))
          .where(and(eq(memberships.userId, user.id), eq(memberships.orgId, claims.orgId)))
          .limit(1)
      : [];
    // A changed role makes the token stale: the client refreshes and gets the new role.
    if (!membership || membership.role !== claims.role || session.orgId !== claims.orgId) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");

    req.auth = { id: user.id, name: user.name, email: user.email, role: claims.role, orgId: claims.orgId, orgName: membership.orgName };
    next();
  };
}

/** Allows only members of an organization (optionally with one of `roles`). */
export function requireOrg(roles?: readonly Role[]): RequestHandler {
  return (req, _res, next) => {
    const user = req.auth;
    if (!user) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
    if (!user.orgId) throw forbidden("This endpoint works inside an organization.");
    if (roles && !roles.includes(user.role)) throw forbidden();
    next();
  };
}

export function requirePlatformAdmin(): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
    if (req.auth.role !== "platform_admin") throw forbidden();
    next();
  };
}

export const orgUser = (req: Express.Request): OrgUser => req.auth as OrgUser;
