/**
 * POST /api/assistant — streams an answer about one project as NDJSON events
 * (meta, delta..., done | error). Session, organization and input are checked
 * before anything is sent to the model.
 */
import { assistantRequestSchema, prepareAssistant } from "@/server/ai/assistant";
import { getAiConfig, isAssistantEnabled } from "@/server/ai/config";
import { getSessionUser } from "@/server/auth/session";

function jsonError(status: number, code: string, message: string, fieldErrors?: Record<string, string>) {
  return Response.json({ error: { code, message, ...(fieldErrors ? { fieldErrors } : {}) } }, { status });
}

export async function POST(req: Request): Promise<Response> {
  const config = getAiConfig();
  if (!isAssistantEnabled(config)) return jsonError(503, "DISABLED", "The assistant is turned off.");

  const user = await getSessionUser();
  if (!user) return jsonError(401, "UNAUTHENTICATED", "Your session has expired. Sign in again.");
  if (!user.orgId) return jsonError(403, "FORBIDDEN", "The assistant works inside an organization workspace.");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError(400, "VALIDATION", "The request body must be JSON.");
  }
  const parsed = assistantRequestSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0] ?? "form")] ??= issue.message;
    return jsonError(400, "VALIDATION", "Please check your question.", fieldErrors);
  }

  const run = prepareAssistant({ user: { ...user, orgId: user.orgId }, request: parsed.data, config });
  // Same answer for "doesn't exist" and "belongs to another organization".
  if (!run) return jsonError(404, "NOT_FOUND", "Project not found.");

  const encoder = new TextEncoder();
  const events = run(req.signal);
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await events.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
    },
    async cancel() {
      await events.return(undefined);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}
