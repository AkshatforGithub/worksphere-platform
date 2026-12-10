/**
 * GET /api/attachments/:id/download — asks the API for a short-lived signed
 * link to the file (as the signed-in user, so tenant and permission checks
 * apply) and redirects the browser to it. The link expires in minutes and the
 * bucket stays private.
 */
import { apiAsUser, ApiError } from "@/server/api/client";
import { getSessionUser } from "@/server/auth/session";

const jsonError = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await getSessionUser();
  if (!user?.orgId) return jsonError(401, "UNAUTHENTICATED", "Your session has expired. Sign in again.");
  const { id } = await params;
  if (!/^[a-z0-9_]{1,64}$/.test(id)) return jsonError(404, "NOT_FOUND", "File not found.");
  try {
    const { data } = await apiAsUser<{ data: { url: string } }>(`/attachments/${encodeURIComponent(id)}/download`);
    return new Response(null, { status: 302, headers: { location: data.url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (err) {
    if (err instanceof ApiError) {
      const status = [401, 403, 404, 503].includes(err.status) ? err.status : 502;
      return jsonError(status, err.code, status === 502 ? "The file is unavailable right now. Try again in a moment." : err.message);
    }
    throw err;
  }
}
