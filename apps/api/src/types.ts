import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import type { Logger } from "./lib/logger.js";
import type { Role } from "./lib/permissions.js";
import type { Embedder } from "./ai/embeddings.js";
import type { RateLimiter } from "./lib/rate-limit.js";
import type { ChatProvider } from "./ai/providers.js";
import type { AnalyticsClient } from "./lib/analytics-client.js";
import type { Redis } from "ioredis";
import type { Queues } from "./jobs/queues.js";
import type { RealtimeHub } from "./realtime/hub.js";
import type { ObjectStore } from "./integrations/storage.js";

/** The signed-in caller, re-loaded from the database on every request. */
export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  orgId: string | null;
  orgName: string | null;
};
export type OrgUser = AuthUser & { orgId: string; role: Exclude<Role, "platform_admin"> };

export type Deps = {
  db: Db;
  config: Config;
  logger: Logger;
  /** Overridable in tests; by default built from config. */
  createChatProvider?: () => ChatProvider;
  /** Overridable in tests; by default built from config. */
  createEmbedder?: () => Embedder;
  /** Shared by the login and assistant limits; one per app instance. */
  rateLimiter?: RateLimiter;
  /** Overridable in tests; by default built from config (ANALYTICS_URL). */
  analytics?: AnalyticsClient;
  /** Present when REDIS_URL is set: background jobs, live updates. Without them those features answer 503. */
  queues?: Queues;
  hub?: RealtimeHub;
  publisher?: Redis;
  /** Object storage for attachments; null when STORAGE_DRIVER=off. Overridable in tests; by default built from config. */
  storage?: ObjectStore | null;
  /** Aborted when the process starts shutting down: long-lived streams end so the server can close. */
  stopping?: AbortSignal;
};

/** What every service function receives. */
export type Ctx = { db: Db; user: OrgUser; requestId: string };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      id: string;
      auth?: AuthUser;
      /** The sign-in session the access token belongs to. */
      sessionId?: string;
      /** When the access token stops being valid (ms since epoch); long-lived streams end then. */
      tokenExpiresAt?: number;
    }
  }
}
