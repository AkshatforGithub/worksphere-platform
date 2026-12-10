/**
 * Replaces `fetch` with a small fake of the WorkSphere API, so server code in
 * the web app runs for real while the API's answers are controlled per test.
 *
 *   const api = fakeApi({ "POST /projects": () => ({ status: 201, body: { data: { id: "prj_1" } } }) });
 *   ...
 *   expect(api.calls[0]).toMatchObject({ method: "POST", path: "/projects", token: expect.any(String) });
 */
import { vi } from "vitest";

export type ApiCall = { method: string; path: string; body: unknown; token: string | null };
type Reply = { status?: number; body?: unknown } | Response;
type Handler = (call: ApiCall) => Reply | Promise<Reply>;

const NAMES: Record<string, { name: string; email: string; orgName: string | null }> = {
  u_admin: { name: "Priya Admin", email: "admin@worksphere.test", orgName: null },
  u_owner: { name: "Omar Owner", email: "owner@acme.test", orgName: "Acme Robotics" },
  u_pm: { name: "Maya Manager", email: "pm@acme.test", orgName: "Acme Robotics" },
  u_member: { name: "Jay Member", email: "member@acme.test", orgName: "Acme Robotics" },
  u_gowner: { name: "Grace Owner", email: "owner@globex.test", orgName: "Globex Logistics" },
};

/** Default `/me`: trusts the token's payload (the real API re-checks the database). */
const me: Handler = ({ token }) => {
  if (!token) return { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } } };
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  const known = NAMES[payload.sub] ?? { name: payload.sub, email: `${payload.sub}@test`, orgName: null };
  return {
    body: {
      data: { id: payload.sub, role: payload.role, orgId: payload.orgId, sessionId: payload.sid, ...known, features: { assistant: true, assistantModel: "demo model with fixed answers", realtime: true, agents: ["triage"] } },
    },
  };
};

export function fakeApi(routes: Record<string, Handler> = {}) {
  const calls: ApiCall[] = [];
  const handlers: Record<string, Handler> = { "GET /me": me, ...routes };
  const fetchMock = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v1/, "") + url.search;
    const method = (init.method ?? "GET").toUpperCase();
    const auth = new Headers(init.headers).get("authorization");
    const call: ApiCall = { method, path, body: init.body ? JSON.parse(String(init.body)) : undefined, token: auth?.replace(/^Bearer /, "") ?? null };
    if (path !== "/me") calls.push(call);
    const handler = handlers[`${method} ${path}`] ?? handlers[`${method} ${url.pathname.replace(/^\/api\/v1/, "")}`];
    if (!handler) return Response.json({ error: { code: "NOT_FOUND", message: `No fake for ${method} ${path}` } }, { status: 404 });
    const reply = await handler(call);
    if (reply instanceof Response) return reply;
    return reply.status === 204 ? new Response(null, { status: 204 }) : Response.json(reply.body ?? {}, { status: reply.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

export const apiError = (status: number, code: string, message: string, details?: Record<string, string>) => ({
  status,
  body: { error: { code, message, ...(details ? { details } : {}), requestId: "req-test" } },
});
