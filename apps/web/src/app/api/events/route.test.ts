// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, fakeApi } from "../../../../tests/helpers/fake-api";
import { signInAs, signOut } from "../../../../tests/helpers/next-mocks";
import { GET } from "./route";

vi.mock("next/headers", async () => (await import("../../../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../../../tests/helpers/next-mocks")).navigationMock);

const get = () => GET(new Request("http://localhost/api/events"));
const sse = 'retry: 3000\n\nevent: ready\ndata: {"unread":2}\n\n';

beforeEach(() => signOut());
afterEach(() => vi.unstubAllGlobals());

describe("GET /api/events", () => {
  it("opens the API's stream as the signed-in user and passes it through (success path)", async () => {
    await signInAs("u_member");
    const api = fakeApi({ "GET /events": () => new Response(sse, { headers: { "content-type": "text/event-stream" } }) });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toContain("no-cache");
    expect(await res.text()).toBe(sse);
    expect(api.calls[0]).toMatchObject({ path: "/events", token: expect.stringContaining(".") });
  });

  it("needs a session and an organization (authorization)", async () => {
    fakeApi();
    expect((await get()).status).toBe(401);
    await signInAs("u_admin");
    expect((await get()).status).toBe(403);
  });

  it("answers 503 without calling the API when live updates are switched off", async () => {
    await signInAs("u_member");
    const api = fakeApi({
      "GET /me": () => ({ body: { data: { id: "u_member", role: "member", orgId: "org_acme", name: "Jay", email: "j@t", orgName: "Acme", features: { assistant: false, assistantModel: null, realtime: false } } } }),
    });
    expect((await get()).status).toBe(503);
    expect(api.calls).toEqual([]);
  });

  it("keeps the API's rate limit, and says 'try later' when the API is down (failure path)", async () => {
    await signInAs("u_member");
    fakeApi({ "GET /events": () => apiError(429, "RATE_LIMITED", "Too many live connections. Close a tab and try again.") });
    const limited = await get();
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.message).toContain("Too many live connections");

    const { fetchMock } = fakeApi();
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => (String(url).endsWith("/me") ? fetchMock(url, init) : Promise.reject(new TypeError("ECONNREFUSED")))));
    const down = await get();
    expect(down.status).toBe(502);
    expect(JSON.stringify(await down.json())).not.toContain("ECONNREFUSED");
  });
});
