/**
 * Server-side session access (the "Data Access Layer" entry point).
 *
 * Every page, data loader and server action that needs the user goes through
 * these helpers, so authorization is enforced on the server regardless of what
 * the proxy or the UI did.
 */
import "server-only";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getSessionSecret, SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/lib/auth/config";
import type { Role } from "@/lib/auth/roles";
import { signSession, verifySession } from "@/lib/auth/session-token";
import { db } from "@/server/mock/db";

/** The narrow view of the signed-in user that pages and the client receive. */
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  orgId: string | null;
  orgName: string | null;
};

/** Reads and verifies the cookie, then loads the user. Deduplicated per request. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // Expiry is checked against the current time, which must be read per request,
  // never captured into a prerendered shell (Cache Components rule).
  await io();
  const payload = await verifySession(token, getSessionSecret(), Date.now());
  if (!payload) return null;

  const user = db.users.find((u) => u.id === payload.sub);
  // The user must still exist and still hold the role/org the token claims.
  if (!user || user.role !== payload.role || user.orgId !== payload.orgId) return null;

  const org = user.orgId ? db.organizations.find((o) => o.id === user.orgId) : null;
  return { id: user.id, name: user.name, email: user.email, role: user.role, orgId: user.orgId, orgName: org?.name ?? null };
});

/** Signed-in user or a redirect to /login. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return user;
}

/** Signed-in user holding one of `roles`, or a redirect to /forbidden. */
export async function requireRole(roles: readonly Role[]): Promise<SessionUser> {
  const user = await requireUser();
  if (!roles.includes(user.role)) redirect("/forbidden");
  return user;
}

/** Workspace user with an organization; the tenant id every query is scoped by. */
export async function requireOrgUser(roles?: readonly Role[]): Promise<SessionUser & { orgId: string }> {
  const user = roles ? await requireRole(roles) : await requireUser();
  if (!user.orgId) redirect("/forbidden");
  return user as SessionUser & { orgId: string };
}

export async function startSession(user: { id: string; role: Role; orgId: string | null }): Promise<void> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const token = await signSession({ sub: user.id, role: user.role, orgId: user.orgId, exp }, getSessionSecret());
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
