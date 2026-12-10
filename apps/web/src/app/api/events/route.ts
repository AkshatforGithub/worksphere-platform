/**
 * GET /api/events — the live-update stream (Server-Sent Events), forwarded from
 * the API as the signed-in user. The browser never holds the session token: the
 * cookie stays httpOnly and this handler adds the bearer token itself.
 *
 * Status codes tell the client what to do next: 401/403/503 mean "stop trying"
 * (signed out, not allowed, switched off); 502 means "the API is restarting or
 * unreachable, try again later".
 */
import { apiUrl, sessionToken } from "@/server/api/client";
import { getSessionUser } from "@/server/auth/session";

const jsonError = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

export async function GET(req: Request): Promise<Response> {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "UNAUTHENTICATED", "Your session has expired. Sign in again.");
  if (!user.orgId) return jsonError(403, "FORBIDDEN", "Live updates work inside an organization workspace.");
  if (!user.features.realtime) return jsonError(503, "UNAVAILABLE", "Live updates are switched off.");

  let upstream: Response;
  try {
    upstream = await fetch(apiUrl("/events"), {
      headers: { authorization: `Bearer ${await sessionToken()}`, accept: "text/event-stream" },
      signal: req.signal,
      cache: "no-store",
    });
  } catch {
    return jsonError(502, "UNAVAILABLE", "Live updates are unavailable right now. The page still works; refresh to see changes.");
  }

  if (!upstream.ok || !upstream.body) {
    // 401/429/503 from the API keep their meaning; anything else is "try later".
    const status = [401, 403, 429, 503].includes(upstream.status) ? upstream.status : 502;
    const body = await upstream.json().catch(() => null);
    return jsonError(status, body?.error?.code ?? "UNAVAILABLE", body?.error?.message ?? "Live updates are unavailable right now.");
  }

  return new Response(upstream.body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
  });
}
