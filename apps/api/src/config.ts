import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().url(),
  // Signs access tokens (HS256). The web app holds the same value to check them.
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().max(90).default(14),
  SESSION_MAX_DAYS: z.coerce.number().int().positive().max(365).default(30),
  // A used refresh token presented again within this window is treated as a parallel request, not theft.
  REFRESH_REUSE_GRACE_SECONDS: z.coerce.number().int().min(0).max(120).default(20),
  // Express "trust proxy": which hops may set X-Forwarded-For (for rate limits and session IPs).
  TRUST_PROXY: z.string().default("loopback"),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DEMO_LOGIN: z.enum(["true", "false"]).default("false"),
  AI_PROVIDER: z.enum(["off", "fake", "openai-compatible"]).catch("off").default("off"),
  AI_BASE_URL: z.string().url().default("https://api.x.ai/v1"),
  AI_MODEL: z.string().default(""),
  AI_API_KEY: z.string().default(""),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(4000).default(700),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  // Safety limits and allowlists (Assessment 04).
  AI_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  AI_RATE_LIMIT_PER_DAY: z.coerce.number().int().positive().default(200),
  // Tools the assistant may propose (comma-separated). Empty: answers only, no proposals.
  AI_TOOLS: z.string().default("create_task"),
  // Content search may return. Any of: project, task, comment.
  AI_DATA_SOURCES: z.string().default("project,task,comment"),
  AI_PROPOSAL_TTL_MINUTES: z.coerce.number().int().positive().max(1440).default(15),
  // Search over project content (Assessment 03). "local" needs no key.
  EMBEDDING_PROVIDER: z.enum(["local", "openai-compatible"]).default("local"),
  EMBEDDING_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  EMBEDDING_MODEL: z.string().default(""),
  EMBEDDING_API_KEY: z.string().default(""),
  // Bump to re-index everything, e.g. after changing the model or the chunking.
  EMBEDDING_VERSION: z.coerce.number().int().positive().default(1),
  // Analytics service (Assessment 06). Empty URL: analytics is switched off and the rest works as before.
  ANALYTICS_URL: z.union([z.literal(""), z.string().url()]).default(""),
  // Signs the short-lived tokens this API sends to the analytics service. Must differ from JWT_SECRET.
  ANALYTICS_SERVICE_SECRET: z.string().default(""),
  ANALYTICS_TIMEOUT_MS: z.coerce.number().int().positive().max(60_000).default(5_000),
  ANALYTICS_BRIEFING_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(45_000),
  // Redis for queues and real-time updates (Assessment 07). Empty: no jobs, no live updates; everything else works.
  REDIS_URL: z.union([z.literal(""), z.string().regex(/^rediss?:\/\//, "must start with redis:// or rediss://")]).default(""),
  // Prefix for every queue key, so environments (and tests) can share one Redis safely.
  QUEUE_PREFIX: z.string().regex(/^[a-z0-9:_-]+$/).default("ws"),
  JOB_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  JOB_BACKOFF_MS: z.coerce.number().int().min(10).max(60_000).default(1_000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  OUTBOX_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(2_000),
  REMINDER_EVERY_MINUTES: z.coerce.number().int().min(1).max(1440).default(60),
  // Agent workflows (AI extension). Empty: switched off.
  AI_AGENTS: z.string().default("triage"),
  AGENT_MAX_ACTIONS: z.coerce.number().int().min(1).max(20).default(8),
  AGENT_PLAN_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(2),
  AGENT_APPROVAL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
}).superRefine((c, ctx) => {
  if (!c.ANALYTICS_URL) return;
  if (c.ANALYTICS_SERVICE_SECRET.length < 32) ctx.addIssue({ code: "custom", path: ["ANALYTICS_SERVICE_SECRET"], message: "must be at least 32 characters when ANALYTICS_URL is set" });
  else if (c.ANALYTICS_SERVICE_SECRET === c.JWT_SECRET) ctx.addIssue({ code: "custom", path: ["ANALYTICS_SERVICE_SECRET"], message: "must not be the same as JWT_SECRET" });
});

export type Config = z.infer<typeof schema>;

/** Reads and validates the environment once; fails fast with a readable message. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return parsed.data;
}
