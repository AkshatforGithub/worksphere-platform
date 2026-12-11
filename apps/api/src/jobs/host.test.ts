import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { db, logger, pool } from "../test/helpers.js";
import { connect, dropPrefix, redisTestConfig } from "../test/redis.js";
import { startHealthServer, startWorkerHost } from "./host.js";

const servers: Server[] = [];
afterAll(() => servers.forEach((s) => s.close()));

async function healthServer(ready: () => Promise<boolean>) {
  const server = await startHealthServer(0, ready, "127.0.0.1");
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("worker health server", () => {
  it("answers 200 when its dependencies are ready", async () => {
    const base = await healthServer(async () => true);
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 503 when Redis or the database is down", async () => {
    const base = await healthServer(async () => false);
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "not_ready" });
  });

  it("serves nothing else", async () => {
    const base = await healthServer(async () => true);
    expect((await fetch(`${base}/metrics`)).status).toBe(404);
    expect((await fetch(`${base}/health`, { method: "POST" })).status).toBe(404);
  });
});

describe("worker host", () => {
  it("starts the runtime, reports ready, and stops cleanly", async () => {
    const config = redisTestConfig();
    const host = await startWorkerHost({ db, pool, config, logger });
    try {
      expect(await host.ready()).toBe(true);
    } finally {
      await host.close();
      const redis = connect("host-cleanup");
      await dropPrefix(redis, config.QUEUE_PREFIX);
      await redis.quit();
    }
  });
});

describe("WORKER_IN_PROCESS setting", () => {
  const base = { DATABASE_URL: "postgres://x@127.0.0.1/x", JWT_SECRET: "x".repeat(32) };
  it("defaults to a separate worker", () => {
    expect(loadConfig(base).WORKER_IN_PROCESS).toBe("false");
  });
  it("needs Redis", () => {
    expect(() => loadConfig({ ...base, WORKER_IN_PROCESS: "true" })).toThrow(/WORKER_IN_PROCESS: needs REDIS_URL/);
    expect(loadConfig({ ...base, WORKER_IN_PROCESS: "true", REDIS_URL: "redis://127.0.0.1:6380" }).WORKER_IN_PROCESS).toBe("true");
  });
});
