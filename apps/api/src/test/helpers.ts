import request from "supertest";
import { createApp } from "../app.js";
import { loadConfig } from "../config.js";
import { createDb } from "../db/client.js";
import { seed } from "../db/seed.js";
import { createLogger } from "../lib/logger.js";
import { signSession } from "../lib/session-token.js";
import type { Embedder } from "../ai/embeddings.js";
import type { ChatProvider } from "../ai/providers.js";

const config = loadConfig();
export const { db, pool } = createDb(config.DATABASE_URL);
export const logger = createLogger("silent");

export function makeApp(overrides: { createChatProvider?: () => ChatProvider; createEmbedder?: () => Embedder; config?: Partial<typeof config> } = {}) {
  return createApp({ db, logger, config: { ...config, ...overrides.config }, createChatProvider: overrides.createChatProvider, createEmbedder: overrides.createEmbedder });
}

export const resetDb = () => seed(db);

const ROLES = {
  u_admin: ["platform_admin", null],
  u_owner: ["org_owner", "org_acme"],
  u_pm: ["project_manager", "org_acme"],
  u_member: ["member", "org_acme"],
  u_ravi: ["member", "org_acme"],
  u_gowner: ["org_owner", "org_globex"],
  u_gmember: ["member", "org_globex"],
} as const;
export type SeedUser = keyof typeof ROLES;

export function tokenFor(user: SeedUser, expiresInSeconds = 3600): string {
  const [role, orgId] = ROLES[user];
  return signSession({ sub: user, role, orgId, exp: Math.floor(Date.now() / 1000) + expiresInSeconds }, config.SESSION_SECRET);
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
