import { and, eq } from "drizzle-orm";
import type { RequestHandler } from "express";
import { memberships, organizations, users } from "../db/schema.js";
import { AppError, forbidden } from "../lib/errors.js";
import type { Role } from "../lib/permissions.js";
import { verifySession } from "../lib/session-token.js";
import type { Deps, OrgUser } from "../types.js";

/**
 * Verifies the bearer token, then re-loads the user and membership so a token
 * stops working as soon as the role or organization changes.
 */
export function authenticate({ db, config }: Deps): RequestHandler {
  return async (req, _res, next) => {
    const header = req.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    const payload = verifySession(token, config.SESSION_SECRET);
    if (!payload) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");

    const [user] = await db.select().from(users).where(eq(users.id, payload.sub)).limit(1);
    if (!user) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");

    if (payload.role === "platform_admin") {
      if (!user.isPlatformAdmin || payload.orgId !== null) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
      req.auth = { id: user.id, name: user.name, email: user.email, role: "platform_admin", orgId: null, orgName: null };
      return next();
    }

    const [membership] = payload.orgId
      ? await db
          .select({ role: memberships.role, orgName: organizations.name })
          .from(memberships)
          .innerJoin(organizations, eq(organizations.id, memberships.orgId))
          .where(and(eq(memberships.userId, user.id), eq(memberships.orgId, payload.orgId)))
          .limit(1)
      : [];
    if (!membership || membership.role !== payload.role) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");

    req.auth = { id: user.id, name: user.name, email: user.email, role: payload.role, orgId: payload.orgId, orgName: membership.orgName };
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
