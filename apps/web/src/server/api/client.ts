/**
 * Server-side client for the WorkSphere API (apps/api). The browser never talks
 * to the API directly: pages, server actions and route handlers call it here
 * with the signed-in user's access token from the httpOnly cookie.
 */
import "server-only";
import { cookies, headers } from "next/headers";
import { ACCESS_COOKIE } from "@/lib/auth/config";
import { api, type Options } from "./client-core";

export { api, ApiError, apiUrl } from "./client-core";

/** The access token from the cookie, if any. */
export async function sessionToken(): Promise<string | null> {
  return (await cookies()).get(ACCESS_COOKIE)?.value ?? null;
}

/** The browser's address and user agent, forwarded to the API. */
export async function clientInfo(): Promise<NonNullable<Options["client"]>> {
  const h = await headers();
  return { forwardedFor: h.get("x-forwarded-for"), userAgent: h.get("user-agent") };
}

/** Same as `api`, as the signed-in user. */
export async function apiAsUser<T>(path: string, options: Omit<Options, "token"> = {}): Promise<T> {
  return api<T>(path, { ...options, token: await sessionToken() });
}
