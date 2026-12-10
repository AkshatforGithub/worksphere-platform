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
import { verifyAccessToken } from "@/lib/auth/access-token";
import { ACCESS_COOKIE, getJwtSecret, REFRESH_COOKIE } from "@/lib/auth/config";
import type { Role } from "@/lib/auth/roles";
import { api, ApiError } from "@/server/api/client";
import { writeTokenCookies, type TokenPair } from "./tokens";

/** The narrow view of the signed-in user that pages and the client receive. */
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  orgId: string | null;
  orgName: string | null;
  features: { assistant: boolean; assistantModel: string | null; analytics?: boolean; realtime?: boolean; agents?: string[] };
};

/**
 * Reads and verifies the cookie, then asks the API who the user is. The API
 * re-checks the token and the membership, so a changed role or removed member
 * is signed out on the next request. Deduplicated per request.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  // Expiry is checked against the current time, which must be read per request,
  // never captured into a prerendered shell (Cache Components rule).
  await io();
  // Cheap local check first, so obviously bad cookies never reach the API.
  if (!token || !(await verifyAccessToken(token, getJwtSecret(), Date.now()))) return null;
  try {
    return (await api<{ data: SessionUser }>("/me", { token })).data;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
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

/** Stores the tokens the API issued at sign-in in httpOnly cookies. */
export async function startSession(tokens: TokenPair): Promise<void> {
  writeTokenCookies(await cookies(), tokens);
}

/** Ends the session on the API (so the tokens stop working everywhere), then clears the cookies. */
export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(ACCESS_COOKIE)?.value;
  if (token) await api("/auth/logout", { method: "POST", token }).catch(() => undefined);
  jar.delete(ACCESS_COOKIE);
  jar.delete(REFRESH_COOKIE);
}
