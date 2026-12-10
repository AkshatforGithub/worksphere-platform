/**
 * Small benchmark for the A08 integration paths.
 *
 *   npm run bench:integrations -w api                     # in-process only
 *   BENCH_API_URL=http://localhost:4000 npm run bench:integrations -w api   # plus HTTP against a running API
 *
 * In-process: webhook signature verification and ICS feed building.
 * HTTP (optional, needs the seeded demo data): MCP `tools/call list_tasks` and
 * the calendar feed, end to end through auth, scopes, validation and the database.
 * The HTTP part creates a short-lived token and calendar link for the demo
 * member and revokes both afterwards.
 */
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { buildCalendar, type CalendarEvent } from "../src/integrations/ics.js";
import { signPayload, verifySignature } from "../src/modules/webhooks/signature.js";

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

async function measure(name: string, runs: number, fn: () => unknown | Promise<unknown>, warmup = 20) {
  for (let i = 0; i < warmup; i++) await fn();
  const times: number[] = [];
  const start = performance.now();
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn();
    times.push(performance.now() - t);
  }
  const total = performance.now() - start;
  times.sort((a, b) => a - b);
  console.log(`${name.padEnd(34)} runs=${String(runs).padStart(5)}  ops/s=${(runs / (total / 1000)).toFixed(0).padStart(7)}  p50=${pct(times, 50).toFixed(3)}ms  p95=${pct(times, 95).toFixed(3)}ms`);
}

// --- in-process ---------------------------------------------------------------
const secret = `whsec_${randomBytes(32).toString("base64")}`;
const body = Buffer.from(JSON.stringify({ type: "email.delivered", data: { email_id: "x", tags: { delivery_id: "eml_abc" } } }));
const ts = Math.floor(Date.now() / 1000);
const headers = { id: "msg_1", timestamp: String(ts), signature: `v1,${signPayload(secret, "msg_1", ts, body)}` };
await measure("webhook verify (valid)", 20000, () => {
  if (!verifySignature(secret, headers, body, { toleranceSeconds: 300 }).ok) throw new Error("verify failed");
});
await measure("webhook verify (bad signature)", 20000, () => verifySignature(secret, { ...headers, signature: "v1,AAAA" }, body, { toleranceSeconds: 300 }));

const events: CalendarEvent[] = Array.from({ length: 200 }, (_, i) => ({
  uid: `task-${i}@worksphere`,
  date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`,
  summary: `WS-${i} Ship the thing, with commas; and semicolons — ünïcode`,
  description: "A longer description that will need folding because it runs past seventy-five octets per line.\nSecond line.",
  url: `http://localhost:3000/projects/p_platform/tasks/t${i}`,
}));
await measure("ics build (200 events)", 500, () => buildCalendar({ name: "WorkSphere — Jay Member", events }));

// --- HTTP (optional) ------------------------------------------------------------
const base = process.env.BENCH_API_URL?.replace(/\/+$/, "");
if (base) {
  const api = `${base}/api/v1`;
  const json = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${api}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
    if (!res.ok && res.status !== 204) throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
  const login = await json("/auth/login", { method: "POST", body: JSON.stringify({ email: "member@acme.test", password: "worksphere-demo-2026" }) });
  const auth = { authorization: `Bearer ${login.data.accessToken}` };
  const token = (await json("/me/api-tokens", { method: "POST", headers: auth, body: JSON.stringify({ name: "benchmark", scopes: ["tasks:read"], expiresInDays: 1 }) })).data;
  const feed = (await json("/me/calendar-feed", { method: "POST", headers: auth })).data;
  try {
    let id = 0;
    // MCP calls are rate limited per token (MCP_RATE_LIMIT_PER_MINUTE, 60 by default): stay under it.
    await measure("mcp tools/call list_tasks (http)", 50, async () => {
      const res = await fetch(`${api}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "list_tasks", arguments: { projectId: "p_platform" } } }),
      });
      const out = await res.json();
      if (out.result?.isError || !out.result) throw new Error(`list_tasks failed: ${JSON.stringify(out).slice(0, 200)}`);
    }, 5);
    // The feed is rate limited to 30 a minute per link: stay under it.
    await measure("calendar feed GET (http)", 25, async () => {
      const res = await fetch(feed.url);
      if (!res.ok) throw new Error(`feed -> ${res.status}`);
      await res.text();
    }, 2);
  } finally {
    await json(`/me/api-tokens/${token.id}`, { method: "DELETE", headers: auth });
    await json("/me/calendar-feed", { method: "DELETE", headers: auth });
  }
} else {
  console.log("(set BENCH_API_URL to also measure MCP and the calendar feed over HTTP)");
}
