import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RealtimeHub, orgChannel, publish, userChannel } from "../../realtime/hub.js";
import { makeApp, resetDb, tokenFor, type SeedUser } from "../../test/helpers.js";
import { connect, redisTestConfig } from "../../test/redis.js";

const config = redisTestConfig();
const subscriber = connect("sse-sub");
const publisher = connect("sse-pub");
const hub = new RealtimeHub(subscriber);
const stopping = new AbortController();
let server: Server;
let base: string;
const open: AbortController[] = [];

type Frame = { event: string; data: unknown };

/** Opens the stream and collects parsed frames until `until` matches or the stream ends. */
async function listen(token: string | null) {
  const ctrl = new AbortController();
  open.push(ctrl);
  const res = await fetch(`${base}/api/v1/events`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: ctrl.signal });
  const frames: Frame[] = [];
  let ended = false;
  if (res.ok && res.body) {
    void (async () => {
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (event && data) frames.push({ event, data: JSON.parse(data) });
          }
        }
      } catch {
        /* aborted */
      }
      ended = true;
    })();
  }
  const waitFor = async (pred: (f: Frame[]) => boolean, ms = 3000) => {
    const until = Date.now() + ms;
    while (!pred(frames)) {
      if (Date.now() > until) throw new Error(`no matching frame; got ${JSON.stringify(frames)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { res, frames, waitFor, ended: () => ended, close: () => ctrl.abort() };
}

const stream = (user: SeedUser, ttl = 900) => listen(tokenFor(user, ttl));

beforeAll(async () => {
  const app = makeApp({ hub, publisher, stopping: stopping.signal, config });
  await new Promise<void>((r) => (server = app.listen(0, "127.0.0.1", () => r())));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => resetDb());
afterEach(() => open.splice(0).forEach((c) => c.abort()));
afterAll(async () => {
  stopping.abort();
  await new Promise((r) => server.close(r));
  await hub.close();
  await publisher.quit();
});

describe("live updates (SSE)", () => {
  it("streams hints for the caller's organization and for the caller", async () => {
    const s = await stream("u_member");
    expect(s.res.status).toBe(200);
    expect(s.res.headers.get("content-type")).toContain("text/event-stream");
    await s.waitFor((f) => f.some((x) => x.event === "ready"));
    expect(s.frames[0]).toEqual({ event: "ready", data: { unread: 0 } });

    await publish(publisher, orgChannel("org_acme"), { type: "task.updated", taskId: "t1", projectId: "p_platform" });
    await publish(publisher, userChannel("u_member"), { type: "notification", unread: 3 });
    await s.waitFor((f) => f.filter((x) => x.event === "change").length === 2);
    expect(s.frames.filter((x) => x.event === "change").map((x) => x.data)).toEqual([
      { type: "task.updated", taskId: "t1", projectId: "p_platform" },
      { type: "notification", unread: 3 },
    ]);
  });

  it("never sends another organization's or another person's hints", async () => {
    const acme = await stream("u_member");
    const globex = await stream("u_gmember");
    await Promise.all([acme.waitFor((f) => f.length > 0), globex.waitFor((f) => f.length > 0)]);

    await publish(publisher, orgChannel("org_globex"), { type: "task.updated", taskId: "t10" });
    await publish(publisher, userChannel("u_ravi"), { type: "notification", unread: 1 });
    await globex.waitFor((f) => f.some((x) => x.event === "change"));
    await new Promise((r) => setTimeout(r, 150));
    expect(acme.frames.filter((x) => x.event === "change")).toEqual([]);
  });

  it("drops malformed messages on the bus", async () => {
    const s = await stream("u_member");
    await s.waitFor((f) => f.length > 0);
    await publisher.publish(orgChannel("org_acme"), "not json");
    await publisher.publish(orgChannel("org_acme"), JSON.stringify({ nope: 1 }));
    await publish(publisher, orgChannel("org_acme"), { type: "task.created" });
    await s.waitFor((f) => f.some((x) => x.event === "change"));
    expect(s.frames.filter((x) => x.event === "change")).toEqual([{ event: "change", data: { type: "task.created" } }]);
  });

  it("refuses a missing or invalid token", async () => {
    expect((await listen(null)).res.status).toBe(401);
    expect((await listen(tokenFor("u_member", 900, { orgId: "org_globex" }))).res.status).toBe(401);
    expect((await listen(tokenFor("u_admin"))).res.status).toBe(403); // platform admins have no organization feed
  });

  it("ends the stream when the access token expires", async () => {
    const s = await stream("u_member", 1);
    await s.waitFor((f) => f.some((x) => x.event === "end"), 3000);
    expect(s.frames.at(-1)).toEqual({ event: "end", data: { reason: "token expired" } });
  });

  it("caps live connections per person", async () => {
    const streams = await Promise.all(Array.from({ length: 5 }, () => stream("u_ravi")));
    await Promise.all(streams.map((s) => s.waitFor((f) => f.length > 0)));
    const sixth = await stream("u_ravi");
    expect(sixth.res.status).toBe(429);
    streams[0]!.close();
    await new Promise((r) => setTimeout(r, 100));
    expect((await stream("u_ravi")).res.status).toBe(200);
  });

  it("answers 503 when live updates are off", async () => {
    const off = makeApp();
    const srv = await new Promise<Server>((r) => {
      const s = off.listen(0, "127.0.0.1", () => r(s));
    });
    const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v1/events`, { headers: { authorization: `Bearer ${tokenFor("u_member")}` } });
    expect(res.status).toBe(503);
    await new Promise((r) => srv.close(r));
  });
});
