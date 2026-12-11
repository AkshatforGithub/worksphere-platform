import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { createLogger } from "./lib/logger.js";
import { createRedis } from "./lib/redis.js";
import { createQueues } from "./jobs/queues.js";
import { RealtimeHub } from "./realtime/hub.js";
import { startWorkerHost } from "./jobs/host.js";

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
const { db, pool } = createDb(config.DATABASE_URL);

// Queues and live updates need Redis; without it the API still serves everything else.
const redis = config.REDIS_URL ? { connection: createRedis(config, "api"), publisher: createRedis(config, "api-publisher"), subscriber: createRedis(config, "api-subscriber") } : null;
const queues = redis ? createQueues(redis.connection, config) : undefined;
const hub = redis ? new RealtimeHub(redis.subscriber) : undefined;
if (!redis) logger.warn("REDIS_URL is not set: background jobs and live updates are off");

const shutdownSignal = new AbortController();
const app = createApp({ db, config, logger, queues, hub, publisher: redis?.publisher, stopping: shutdownSignal.signal });

// Optional: run the worker in this process (WORKER_IN_PROCESS=true), for hosting with a single instance.
const worker = config.WORKER_IN_PROCESS === "true" ? await startWorkerHost({ db, pool, config, logger }) : null;
if (worker) logger.info("background worker running in the API process");

const server = app.listen(config.PORT, () => logger.info({ port: config.PORT, ai: config.AI_PROVIDER }, "api listening"));

// Stop taking new connections, let in-flight requests finish, then close the pool.
let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "shutting down");
  const force = setTimeout(() => process.exit(1), worker ? 25_000 : 10_000).unref();
  shutdownSignal.abort();
  server.close(async () => {
    await worker?.close().catch(() => {});
    await queues?.close().catch(() => {});
    await hub?.close();
    await Promise.all([redis?.connection.quit(), redis?.publisher.quit()].map((p) => p?.catch(() => {})));
    await pool.end().catch(() => {});
    clearTimeout(force);
    process.exit(0);
  });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
