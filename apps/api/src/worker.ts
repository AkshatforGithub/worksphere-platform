/**
 * Worker process: `npm run worker`. Runs the outbox dispatcher, the queues and
 * the schedules. Separate from the API so heavy jobs never slow requests, and
 * so each can be scaled and restarted on its own.
 */
import type { Server } from "node:http";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { createLogger } from "./lib/logger.js";
import { startHealthServer, startWorkerHost } from "./jobs/host.js";

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
if (!config.REDIS_URL) {
  logger.fatal("REDIS_URL is not set; the worker has nothing to do");
  process.exit(1);
}
const { db, pool } = createDb(config.DATABASE_URL);
const host = await startWorkerHost({ db, pool, config, logger });
let health: Server | null = null;
if (config.WORKER_HEALTH_PORT) {
  health = await startHealthServer(config.WORKER_HEALTH_PORT, host.ready);
  logger.info({ port: config.WORKER_HEALTH_PORT }, "worker health check listening");
}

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
  health?.close();
  await host.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
