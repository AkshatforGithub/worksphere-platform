/**
 * Test doubles for Next.js request APIs, so server code (session helpers,
 * data loaders, server actions) runs for real against a fake cookie jar.
 *
 * Usage in a test file:
 *   vi.mock("next/headers", () => headersMock);
 *   vi.mock("next/navigation", () => navigationMock);
 *   await signInAs("u_member");
 */
import { SESSION_COOKIE } from "@/lib/auth/config";
import { signSession } from "@/lib/auth/session-token";

const jar = new Map<string, string>();

export const headersMock = {
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
    has: (name: string) => jar.has(name),
  }),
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
  const token = await signSession(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { sub: userId, role: u.role as any, orgId: u.orgId, exp: Math.floor(Date.now() / 1000) + 3600 },
    process.env.SESSION_SECRET!,
  );
  jar.set(SESSION_COOKIE, token);
}

export function signOut(): void {
  jar.clear();
}

export function setRawCookie(value: string): void {
  jar.set(SESSION_COOKIE, value);
}

export function getCookie(): string | undefined {
  return jar.get(SESSION_COOKIE);
}
