// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, fakeApi } from "../../../../tests/helpers/fake-api";
import { signInAs, signOut } from "../../../../tests/helpers/next-mocks";
import { POST } from "./route";

vi.mock("next/headers", async () => (await import("../../../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../../../tests/helpers/next-mocks")).navigationMock);

const post = (body: unknown) => POST(new Request("http://localhost/api/assistant", { method: "POST", body: JSON.stringify(body) }));
const question = { projectId: "p_platform", messages: [{ role: "user", content: "What's overdue?" }] };

beforeEach(() => signOut());
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/assistant", () => {
  it("forwards the question as the user and streams the API's answer back (success path)", async () => {
    await signInAs("u_member");
    const ndjson = '{"type":"meta"}\n{"type":"delta","text":"hi"}\n{"type":"done","citations":[],"unknownKeys":[]}\n';
    const api = fakeApi({
      "POST /projects/p_platform/assistant/answers": () => new Response(ndjson, { headers: { "content-type": "application/x-ndjson", "x-request-id": "req-1" } }),
    });
    const res = await post(question);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");
    expect(res.headers.get("x-request-id")).toBe("req-1");
    expect(await res.text()).toBe(ndjson);
    expect(api.calls[0]).toMatchObject({ body: { messages: question.messages }, token: expect.stringContaining(".") });
  });

  it("passes the API's 404 through for another organization's project", async () => {
    await signInAs("u_member");
    fakeApi({ "POST /projects/p_fleet/assistant/answers": () => apiError(404, "NOT_FOUND", "Project not found.") });
    const res = await post({ ...question, projectId: "p_fleet" });
    expect(res.status).toBe(404);
    expect((await res.json()).error.message).toBe("Project not found.");
  });

  it("requires a session and an organization, and a project id (authorization, invalid input)", async () => {
    fakeApi();
    expect((await post(question)).status).toBe(401);
    await signInAs("u_admin");
    expect((await post(question)).status).toBe(403);
    await signInAs("u_member");
    expect((await post({ messages: [] })).status).toBe(400);
  });

  it("reports a safe message when the API can't be reached (failure path)", async () => {
    await signInAs("u_member");
    const { fetchMock } = fakeApi();
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => (String(url).endsWith("/me") ? fetchMock(url, init) : Promise.reject(new TypeError("ECONNREFUSED")))));
    const res = await post(question);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("ECONNREFUSED");
  });
});
