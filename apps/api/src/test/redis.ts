/**
 * Real Redis for queue and live-update tests. Each test file gets its own key
 * prefix on a separate Redis database, and removes its keys afterwards, so test
 * runs never see each other's (or the dev worker's) jobs.
 */
import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";
import { config } from "./helpers.js";

export const REDIS_URL_TEST = process.env.REDIS_URL_TEST ?? "redis://127.0.0.1:6380/1";

export function redisTestConfig(overrides: Partial<typeof config> = {}) {
  return {
    ...config,
    REDIS_URL: REDIS_URL_TEST,
    QUEUE_PREFIX: `wstest-${randomBytes(4).toString("hex")}`,
    JOB_ATTEMPTS: 2,
    JOB_BACKOFF_MS: 20,
    OUTBOX_POLL_MS: 100,
    WORKER_CONCURRENCY: 2,
    ...overrides,
  };
}

export const connect = (name: string) => new Redis(REDIS_URL_TEST, { maxRetriesPerRequest: null, connectionName: `worksphere-test:${name}` });

export async function dropPrefix(redis: Redis, prefix: string) {
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}:*`, "COUNT", 500);
    cursor = next;
    if (keys.length) await redis.del(...keys);
  } while (cursor !== "0");
}
