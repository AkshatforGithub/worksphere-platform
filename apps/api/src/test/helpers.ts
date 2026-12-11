import request from "supertest";
import { createApp } from "../app.js";
import { loadConfig } from "../config.js";
import { createDb } from "../db/client.js";
import { seed } from "../db/seed.js";
import { createLogger } from "../lib/logger.js";
import { createHmac } from "node:crypto";
import { authSessions } from "../db/schema.js";
import { AUDIENCE, ISSUER } from "../lib/tokens.js";
import type { Embedder } from "../ai/embeddings.js";
import type { ChatProvider } from "../ai/providers.js";
import type { Deps } from "../types.js";

export const config = loadConfig();
export const { db, pool } = createDb(config.DATABASE_URL);
export const logger = createLogger("silent");

export function makeApp(
  overrides: { createChatProvider?: () => ChatProvider; createEmbedder?: () => Embedder; config?: Partial<typeof config> } & Partial<Pick<Deps, "queues" | "hub" | "publisher" | "stopping" | "storage" | "rateLimiter">> = {},
) {
  const { config: configOverrides, ...rest } = overrides;
  return createApp({ db, logger, config: { ...config, ...configOverrides }, ...rest });
}

/** Polls until `check` returns a truthy value (or throws after `timeoutMs`). */
export async function waitFor<T>(check: () => Promise<T | null | undefined | false>, timeoutMs = 5000, label = "condition"): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Demo data plus one live sign-in session per seeded user, so tests can make tokens without logging in. */
export async function resetDb() {
  await seed(db);
  await db.insert(authSessions).values(
    Object.entries(ROLES).map(([user, [, orgId]]) => ({ id: sessionFor(user as SeedUser), userId: user, orgId, expiresAt: new Date(Date.now() + 86_400_000) })),
  );
}

const ROLES = {
  u_admin: ["platform_admin", null],
  u_owner: ["org_owner", "org_acme"],
  u_pm: ["project_manager", "org_acme"],
  u_member: ["member", "org_acme"],
  u_ravi: ["member", "org_acme"],
  u_auditor: ["auditor", "org_acme"],
  u_gowner: ["org_owner", "org_globex"],
  u_gmember: ["member", "org_globex"],
} as const;
export type SeedUser = keyof typeof ROLES;

export const sessionFor = (user: SeedUser) => `ses_test_${user}`;

/** Signs an HS256 access token synchronously (tests only), with optional overrides for tampering tests. */
export function signTestToken(claims: Record<string, unknown>, secret = config.JWT_SECRET, header: Record<string, unknown> = { alg: "HS256", typ: "JWT" }): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const data = `${b64(header)}.${b64(claims)}`;
  return `${data}.${createHmac("sha256", secret).update(data).digest("base64url")}`;
}

export function tokenFor(user: SeedUser, expiresInSeconds = 900, overrides: Record<string, unknown> = {}): string {
  const [role, orgId] = ROLES[user];
  const now = Math.floor(Date.now() / 1000);
  return signTestToken({ sub: user, sid: sessionFor(user), role, orgId, iss: ISSUER, aud: AUDIENCE, iat: now, exp: now + expiresInSeconds, ...overrides });
}

/** Supertest agent that sends the user's bearer token. */
export function as(app: ReturnType<typeof makeApp>, user: SeedUser) {
  const auth = { authorization: `Bearer ${tokenFor(user)}` };
  return {
    get: (url: string) => request(app).get(url).set(auth),
    post: (url: string) => request(app).post(url).set(auth),
    patch: (url: string) => request(app).patch(url).set(auth),
    put: (url: string) => request(app).put(url).set(auth),
    delete: (url: string) => request(app).delete(url).set(auth),
  };
}
