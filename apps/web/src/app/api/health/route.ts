/**
 * GET /api/health — liveness for container and platform health checks. Says
 * only that this server answers; it does not call the API, so an API outage
 * doesn't get the web container restarted too.
 */
import { connection } from "next/server";

export async function GET(): Promise<Response> {
  await connection(); // answer per request, never from a prerendered copy
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
