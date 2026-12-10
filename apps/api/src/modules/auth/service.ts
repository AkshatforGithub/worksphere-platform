import type { Db } from "../../db/client.js";
import { recordAudit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import type { Role } from "../../lib/permissions.js";
import { signSession } from "../../lib/session-token.js";
import type { AuthUser } from "../../types.js";
import { findUserWithMembership } from "./repository.js";

const SESSION_TTL_SECONDS = 8 * 60 * 60;

/**
 * MOCK demo sign-in: email only, no password. Enabled only with DEMO_LOGIN=true
 * and replaced by real authentication in Assessment 04.
 */
export async function createDemoSession(db: Db, secret: string, email: string, requestId: string, now = Date.now()) {
  const found = await findUserWithMembership(db, email);
  // Same message whether or not the account exists, to avoid account enumeration.
  if (!found || (!found.isPlatformAdmin && !found.orgId)) throw new AppError("UNAUTHENTICATED", "We couldn't sign you in with that email.");

  const user: AuthUser = found.isPlatformAdmin
    ? { id: found.id, name: found.name, email: found.email, role: "platform_admin", orgId: null, orgName: null }
    : { id: found.id, name: found.name, email: found.email, role: found.role as Role, orgId: found.orgId, orgName: found.orgName };
  await recordAudit(db, { orgId: user.orgId, actorId: user.id, requestId, action: "auth.signed_in", entityType: "user", entityId: user.id, after: { method: "demo" } });
  const exp = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  const token = signSession({ sub: user.id, role: user.role, orgId: user.orgId, exp }, secret);
  return { token, expiresAt: new Date(exp * 1000).toISOString(), user };
}
