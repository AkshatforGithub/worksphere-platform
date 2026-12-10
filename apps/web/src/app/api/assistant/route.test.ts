// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signInAs, signOut } from "../../../../tests/helpers/next-mocks";
import { resetMockDb } from "@/server/mock/db";
import { POST } from "./route";

vi.mock("next/headers", async () => (await import("../../../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../../../tests/helpers/next-mocks")).navigationMock);

const post = (body: unknown) =>
  POST(new Request("http://localhost/api/assistant", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const question = (content: string, projectId = "p_platform") => ({ projectId, messages: [{ role: "user", content }] });

beforeEach(() => {
  resetMockDb();
  signOut();
  vi.stubEnv("AI_PROVIDER", "fake");
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/assistant", () => {
  it("streams NDJSON events for a signed-in member (success path)", async () => {
    await signInAs("u_member");
    const res = await post(question("What's overdue?"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(events[0].type).toBe("meta");
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("rejects an empty question, an over-long question and a broken body (invalid input)", async () => {
    await signInAs("u_member");
    expect((await post(question("   "))).status).toBe(400);
    expect((await post(question("x".repeat(1001)))).status).toBe(400);
    expect((await post({ projectId: "p_platform", messages: [{ role: "assistant", content: "hi" }] })).status).toBe(400);
    const bad = await post("{not json");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "VALIDATION" } });
  });

  it("requires a session and an organization (authorization)", async () => {
    expect((await post(question("hi"))).status).toBe(401);
    await signInAs("u_admin");
    expect((await post(question("hi"))).status).toBe(403);
  });

  it("answers 404 for another organization's project", async () => {
    await signInAs("u_member");
    const res = await post(question("hi", "p_fleet"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "NOT_FOUND", message: "Project not found." } });
  });

  it("is unavailable when the assistant is turned off", async () => {
    vi.stubEnv("AI_PROVIDER", "off");
    await signInAs("u_member");
    expect((await post(question("hi"))).status).toBe(503);
  });
});
