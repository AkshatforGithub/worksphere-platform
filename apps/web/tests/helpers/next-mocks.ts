/**
 * Test doubles for Next.js request APIs, so server code (session helpers,
 * data loaders, server actions) runs for real against a fake cookie jar.
 *
 * Usage in a test file:
 *   vi.mock("next/headers", () => headersMock);
 *   vi.mock("next/navigation", () => navigationMock);
 *   await signInAs("u_member");
 */
import { ACCESS_COOKIE } from "@/lib/auth/config";
import { signTestAccessToken } from "./tokens";

const jar = new Map<string, string>();

export const headersMock = {
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
    has: (name: string) => jar.has(name),
  }),
  headers: async () => new Headers({ "user-agent": "vitest", "x-forwarded-for": "203.0.113.7" }),
};

/** redirect()/notFound() throw in Next; the doubles throw recognisable errors. */
export class RedirectError extends Error {
  constructor(public readonly url: string) {
    super(`REDIRECT:${url}`);
  }
}
export class NotFoundError extends Error {
  constructor() {
    super("NOT_FOUND");
  }
}

export const navigationMock = {
  redirect: (url: string) => {
    throw new RedirectError(url);
  },
  notFound: () => {
    throw new NotFoundError();
  },
};

const USERS: Record<string, { role: string; orgId: string | null }> = {
  u_admin: { role: "platform_admin", orgId: null },
  u_owner: { role: "org_owner", orgId: "org_acme" },
  u_pm: { role: "project_manager", orgId: "org_acme" },
  u_member: { role: "member", orgId: "org_acme" },
  u_gowner: { role: "org_owner", orgId: "org_globex" },
};

export async function signInAs(userId: keyof typeof USERS): Promise<void> {
  const u = USERS[userId];
  jar.set(ACCESS_COOKIE, await signTestAccessToken({ sub: userId, role: u.role, orgId: u.orgId }));
}

export function signOut(): void {
  jar.clear();
}

export function setRawCookie(value: string): void {
  jar.set(ACCESS_COOKIE, value);
}

/** Any cookie in the jar (defaults to the access token). */
export function getCookie(name: string = ACCESS_COOKIE): string | undefined {
  if (name !== ACCESS_COOKIE) return jar.get(name);
  return jar.get(ACCESS_COOKIE);
}
