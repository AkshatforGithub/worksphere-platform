import { and, eq, gt, isNull, like, sql } from "drizzle-orm";
import type { Db, Tx } from "../../db/client.js";
import { authSessions, memberships, organizations, refreshTokens, users } from "../../db/schema.js";

export async function findUserForLogin(db: Db | Tx, email: string) {
  const [row] = await db
    .select({ id: users.id, name: users.name, email: users.email, isPlatformAdmin: users.isPlatformAdmin, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(1);
  return row ?? null;
}

/** The user's membership (the earliest one; switching organizations comes later). */
export async function findMembership(db: Db | Tx, userId: string, orgId?: string | null) {
  const [row] = await db
    .select({ orgId: memberships.orgId, role: memberships.role, orgName: organizations.name })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(orgId ? and(eq(memberships.userId, userId), eq(memberships.orgId, orgId)) : eq(memberships.userId, userId))
    .orderBy(memberships.createdAt)
    .limit(1);
  return row ?? null;
}

export async function findUser(db: Db | Tx, id: string) {
  const [row] = await db.select({ id: users.id, name: users.name, email: users.email, isPlatformAdmin: users.isPlatformAdmin }).from(users).where(eq(users.id, id)).limit(1);
  return row ?? null;
}

/** A session that can still be used: not revoked and within its absolute lifetime. */
export async function findLiveSession(db: Db | Tx, id: string, userId: string) {
  const [row] = await db
    .select()
    .from(authSessions)
    .where(and(eq(authSessions.id, id), eq(authSessions.userId, userId), isNull(authSessions.revokedAt), gt(authSessions.expiresAt, sql`now()`)))
    .limit(1);
  return row ?? null;
}

/** Locks the token's row so two refreshes with the same token run one after the other. */
export async function lockRefreshToken(tx: Tx, tokenHash: string) {
  const [row] = await tx
    .select({ token: refreshTokens, session: authSessions })
    .from(refreshTokens)
    .innerJoin(authSessions, eq(authSessions.id, refreshTokens.sessionId))
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .for("update", { of: refreshTokens })
    .limit(1);
  return row ?? null;
}

export const revokeSession = (db: Db | Tx, id: string, reason: "logout" | "refresh_reuse" | "membership_ended" | "admin") =>
  db.update(authSessions).set({ revokedAt: new Date(), revokedReason: reason }).where(and(eq(authSessions.id, id), isNull(authSessions.revokedAt))).returning({ id: authSessions.id });

export const revokeAllSessions = (db: Db | Tx, userId: string) =>
  db.update(authSessions).set({ revokedAt: new Date(), revokedReason: "logout_all" }).where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt))).returning({ id: authSessions.id });

export const listLiveSessions = (db: Db | Tx, userId: string) =>
  db
    .select({ id: authSessions.id, createdAt: authSessions.createdAt, lastUsedAt: authSessions.lastUsedAt, expiresAt: authSessions.expiresAt, userAgent: authSessions.userAgent, ip: authSessions.ip })
    .from(authSessions)
    .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt), gt(authSessions.expiresAt, sql`now()`)))
    .orderBy(sql`${authSessions.lastUsedAt} desc`);

/** Demo accounts for the sign-in page (synthetic users only; demo mode only). */
export const listDemoAccounts = (db: Db | Tx) =>
  db
    .select({ email: users.email, name: users.name, isPlatformAdmin: users.isPlatformAdmin, role: memberships.role })
    .from(users)
    .leftJoin(memberships, eq(memberships.userId, users.id))
    .leftJoin(organizations, eq(organizations.id, memberships.orgId))
    // Seeded demo users all use the reserved .test domain; real accounts never appear here.
    .where(like(users.email, "%.test"))
    .orderBy(sql`${users.isPlatformAdmin} desc`, organizations.createdAt, sql`case ${memberships.role} when 'org_owner' then 0 when 'project_manager' then 1 else 2 end`, users.name);
