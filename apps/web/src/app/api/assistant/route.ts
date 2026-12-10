/**
 * POST /api/assistant — forwards a question to the API's assistant endpoint as
 * the signed-in user and streams the NDJSON answer straight back. The browser
 * never sees the session token or the API's address.
 */
import { z } from "zod";
import { apiUrl, sessionToken } from "@/server/api/client";
import { getSessionUser } from "@/server/auth/session";

const bodySchema = z.object({ projectId: z.string().min(1).max(64), messages: z.array(z.unknown()) }).passthrough();

const jsonError = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

export async function POST(req: Request): Promise<Response> {
  const user = await getSessionUser();
  if (!user) return jsonError(401, "UNAUTHENTICATED", "Your session has expired. Sign in again.");
  if (!user.orgId) return jsonError(403, "FORBIDDEN", "The assistant works inside an organization workspace.");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, "VALIDATION", "Please check your question.");
  const { projectId, messages } = parsed.data;

  let upstream: Response;
  try {
    upstream = await fetch(apiUrl(`/projects/${encodeURIComponent(projectId)}/assistant/answers`), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await sessionToken()}` },
      body: JSON.stringify({ messages }),
      signal: req.signal,
      cache: "no-store",
    });
  } catch {
    return jsonError(503, "UNAVAILABLE", "The assistant is unavailable right now. Everything else in WorkSphere works as usual.");
  }

  // Errors (400/404/503) pass through as JSON; a stream passes through as-is.
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
      ...(upstream.headers.get("x-request-id") ? { "x-request-id": upstream.headers.get("x-request-id")! } : {}),
    },
  });
}
