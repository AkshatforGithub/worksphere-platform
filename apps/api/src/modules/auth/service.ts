/**
 * Sign-in, token refresh and sign-out.
 *
 * - Login checks a scrypt hash; unknown emails cost the same time and get the
 *   same message as wrong passwords.
 * - Each login creates a session. Access tokens (15 min) name the session; the
 *   API checks it on every request, so revoking it works immediately.
 * - Refresh tokens rotate on every use. A used token presented again after the
 *   grace period revokes the whole session (the token was probably stolen).
 */
import { eq } from "drizzle-orm";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { authSessions, refreshTokens } from "../../db/schema.js";
import { recordAudit } from "../../lib/audit.js";
import { AppError, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import type { WorkspaceRole } from "../../lib/permissions.js";
import { dummyHash, verifyPassword } from "../../lib/passwords.js";
import { hashToken, newRefreshToken, signAccessToken } from "../../lib/tokens.js";
import type { AuthUser } from "../../types.js";
import * as repo from "./repository.js";

const DAY = 24 * 60 * 60 * 1000;
const BAD_LOGIN = "Email or password is incorrect.";
const SIGN_IN_AGAIN = "Your session has ended. Sign in again.";

export type ClientInfo = { ip: string | null; userAgent: string | null; requestId: string };
type AuthConfig = Pick<Config, "JWT_SECRET" | "REFRESH_TOKEN_TTL_DAYS" | "SESSION_MAX_DAYS" | "REFRESH_REUSE_GRACE_SECONDS">;

/** Who the user is right now, from the database (never from an old token). */
async function currentIdentity(db: Db, userId: string): Promise<AuthUser | null> {
  const user = await repo.findUser(db, userId);
  if (!user) return null;
  if (user.isPlatformAdmin) return { id: user.id, name: user.name, email: user.email, role: "platform_admin", orgId: null, orgName: null };
  const m = await repo.findMembership(db, user.id);
  return m ? { id: user.id, name: user.name, email: user.email, role: m.role as WorkspaceRole, orgId: m.orgId, orgName: m.orgName } : null;
}

async function issueTokens(config: AuthConfig, user: AuthUser, sessionId: string, refreshToken: string, refreshExpiresAt: Date) {
  const access = await signAccessToken({ sub: user.id, sid: sessionId, role: user.role, orgId: user.orgId }, config.JWT_SECRET);
  return { accessToken: access.token, accessTokenExpiresAt: access.expiresAt, refreshToken, refreshTokenExpiresAt: refreshExpiresAt.toISOString(), user };
}

export async function login(db: Db, config: AuthConfig, email: string, password: string, client: ClientInfo) {
  const found = await repo.findUserForLogin(db, email);
  // Always run one hash check, so response time doesn't reveal whether the email exists.
  const valid = await verifyPassword(password, found?.passwordHash ?? (await dummyHash()));
  const user = found && found.passwordHash && valid ? await currentIdentity(db, found.id) : null;
  if (!user) {
    if (found) await recordAudit(db, { orgId: null, actorId: found.id, requestId: client.requestId, action: "auth.login_failed", entityType: "user", entityId: found.id, after: { ip: client.ip } });
    throw new AppError("UNAUTHENTICATED", BAD_LOGIN);
  }

  const now = Date.now();
  const sessionExpires = new Date(now + config.SESSION_MAX_DAYS * DAY);
  const refreshExpires = new Date(Math.min(now + config.REFRESH_TOKEN_TTL_DAYS * DAY, sessionExpires.getTime()));
  const refreshToken = newRefreshToken();
  const sessionId = newId("ses");
  await db.transaction(async (tx) => {
    await tx.insert(authSessions).values({ id: sessionId, userId: user.id, orgId: user.orgId, expiresAt: sessionExpires, ip: client.ip, userAgent: client.userAgent?.slice(0, 300) ?? null });
    await tx.insert(refreshTokens).values({ id: newId("rt"), sessionId, tokenHash: hashToken(refreshToken), expiresAt: refreshExpires });
    await recordAudit(tx, { orgId: user.orgId, actorId: user.id, requestId: client.requestId, action: "auth.signed_in", entityType: "session", entityId: sessionId, after: { method: "password", ip: client.ip } });
  });
  return issueTokens(config, user, sessionId, refreshToken, refreshExpires);
}

export async function refresh(db: Db, config: AuthConfig, presented: string, client: ClientInfo) {
  const now = Date.now();
  const outcome = await db.transaction(async (tx) => {
    const row = await repo.lockRefreshToken(tx, hashToken(presented));
    if (!row) return { error: SIGN_IN_AGAIN } as const;
    const { token, session } = row;
    if (session.revokedAt || session.expiresAt.getTime() <= now || token.expiresAt.getTime() <= now) return { error: SIGN_IN_AGAIN } as const;

    if (token.usedAt && now - token.usedAt.getTime() > config.REFRESH_REUSE_GRACE_SECONDS * 1000) {
      // Reuse after rotation: someone else may hold this token. End the whole session.
      await repo.revokeSession(tx, session.id, "refresh_reuse");
      await recordAudit(tx, { orgId: session.orgId, actorId: session.userId, requestId: client.requestId, action: "auth.refresh_reuse_detected", entityType: "session", entityId: session.id, after: { ip: client.ip } });
      return { error: SIGN_IN_AGAIN } as const;
    }

    const user = await currentIdentity(db, session.userId);
    if (!user || user.orgId !== session.orgId) {
      await repo.revokeSession(tx, session.id, "membership_ended");
      return { error: SIGN_IN_AGAIN } as const;
    }

    const next = newRefreshToken();
    const nextId = newId("rt");
    const nextExpires = new Date(Math.min(now + config.REFRESH_TOKEN_TTL_DAYS * DAY, session.expiresAt.getTime()));
    await tx.insert(refreshTokens).values({ id: nextId, sessionId: session.id, tokenHash: hashToken(next), expiresAt: nextExpires });
    // Within the grace period a used token may be presented again (parallel tabs); keep the first use time.
    await tx.update(refreshTokens).set({ usedAt: token.usedAt ?? new Date(now), replacedBy: token.replacedBy ?? nextId }).where(eq(refreshTokens.id, token.id));
    await tx.update(authSessions).set({ lastUsedAt: new Date(now) }).where(eq(authSessions.id, session.id));
    return { user, sessionId: session.id, next, nextExpires } as const;
  });
  if ("error" in outcome) throw new AppError("UNAUTHENTICATED", SIGN_IN_AGAIN);
  return issueTokens(config, outcome.user, outcome.sessionId, outcome.next, outcome.nextExpires);
}

export async function logout(db: Db, user: AuthUser, sessionId: string, requestId: string) {
  await db.transaction(async (tx) => {
    await repo.revokeSession(tx, sessionId, "logout");
    await recordAudit(tx, { orgId: user.orgId, actorId: user.id, requestId, action: "auth.signed_out", entityType: "session", entityId: sessionId });
  });
}

export async function logoutEverywhere(db: Db, user: AuthUser, requestId: string) {
  return db.transaction(async (tx) => {
    const ended = await repo.revokeAllSessions(tx, user.id);
    await recordAudit(tx, { orgId: user.orgId, actorId: user.id, requestId, action: "auth.signed_out_everywhere", entityType: "user", entityId: user.id, after: { sessions: ended.length } });
    return ended.length;
  });
}

export async function endOwnSession(db: Db, user: AuthUser, sessionId: string, requestId: string) {
  // Only your own sessions: someone else's id is simply not found.
  if (!(await repo.findLiveSession(db, sessionId, user.id))) throw notFound("Session");
  await logout(db, user, sessionId, requestId);
}
