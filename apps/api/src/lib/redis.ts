import { Redis } from "ioredis";
import type { Config } from "../config.js";

/**
 * A Redis connection. BullMQ needs `maxRetriesPerRequest: null` so blocking
 * commands wait out a Redis restart instead of failing jobs.
 */
export function createRedis(config: Pick<Config, "REDIS_URL">, name: string): Redis {
  if (!config.REDIS_URL) throw new Error("REDIS_URL is not set");
  return new Redis(config.REDIS_URL, { maxRetriesPerRequest: null, connectionName: `worksphere:${name}`, lazyConnect: false });
}
