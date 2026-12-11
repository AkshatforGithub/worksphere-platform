/**
 * Starts the background runtime (outbox dispatcher, queue workers, schedules)
 * with its own Redis connections. Used by the worker process (src/worker.ts)
 * and, when WORKER_IN_PROCESS=true, inside the API process: a single free
 * hosting instance can then run both. Separate processes stay the default.
 */
import { createServer, type Server } from "node:http";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import type { Logger } from "../lib/logger.js";
import { createRedis } from "../lib/redis.js";
import { startRuntime } from "./runtime.js";

export type WorkerHost = { close(): Promise<void>; ready(): Promise<boolean> };

export async function startWorkerHost(deps: { db: Db; pool: Pool; config: Config; logger: Logger }): Promise<WorkerHost> {
  const { db, config } = deps;
  const connection = createRedis(config, "worker");
  const publisher = createRedis(config, "worker-publisher");
  const runtime = await startRuntime({ ...deps, connection, publisher });
  return {
    async ready() {
      try {
        await Promise.all([connection.ping(), db.execute(sql`select 1`)]);
        return true;
      } catch {
        return false;
      }
    },
    async close() {
      await runtime.close();
      await Promise.all([connection.quit(), publisher.quit()].map((p) => p.catch(() => {})));
    },
  };
}

/**
 * GET /health on a small HTTP server, for container health checks of the worker
 * (it serves no other HTTP). 200 when Redis and the database answer, else 503.
 */
export function startHealthServer(port: number, ready: () => Promise<boolean>, host = "0.0.0.0"): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    void ready().then((ok) => {
      res.writeHead(ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify({ status: ok ? "ok" : "not_ready" }));
    });
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
