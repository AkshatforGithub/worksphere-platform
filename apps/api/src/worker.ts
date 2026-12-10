/**
 * Worker process: `npm run worker`. Runs the outbox dispatcher, the queues and
 * the schedules. Separate from the API so heavy jobs never slow requests, and
 * so each can be scaled and restarted on its own.
 */
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { createLogger } from "./lib/logger.js";
import { createRedis } from "./lib/redis.js";
import { startRuntime } from "./jobs/runtime.js";

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
if (!config.REDIS_URL) {
  logger.fatal("REDIS_URL is not set; the worker has nothing to do");
  process.exit(1);
}
const { db, pool } = createDb(config.DATABASE_URL);
const connection = createRedis(config, "worker");
const publisher = createRedis(config, "worker-publisher");
const runtime = await startRuntime({ db, pool, config, logger, connection, publisher });

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "worker shutting down");
  const force = setTimeout(() => {
    logger.error("worker did not stop in 25s; exiting");
    process.exit(1);
  }, 25_000);
  force.unref();
  await runtime.close();
  await Promise.all([connection.quit(), publisher.quit(), pool.end()]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
