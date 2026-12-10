// @vitest-environment node
/**
 * Server actions run for real (input checks, session lookup, API calls, error
 * mapping). The API is faked with fixed replies; its own rules are tested in apps/api.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, fakeApi } from "../../tests/helpers/fake-api";
import { getCookie, RedirectError, signInAs, signOut } from "../../tests/helpers/next-mocks";
import { assistantDecisionAction, assistantFeedbackAction, createProjectAction, inviteMemberAction, signInAction, signOutAction } from "./actions";

vi.mock("next/headers", async () => (await import("../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../tests/helpers/next-mocks")).navigationMock);

beforeEach(() => signOut());
afterEach(() => vi.unstubAllGlobals());

const session = (role: string, orgId: string | null) => ({
  status: 201,
  body: {
    data: {
      accessToken: "access.jwt.token",
      accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
      refreshToken: "refresh-token-0123456789",
      refreshTokenExpiresAt: "2099-01-01T00:00:00.000Z",
      user: { id: "u", role, orgId },
    },
  },
});
const pw = "worksphere-demo-2026";

describe("signInAction", () => {
  it("stores the API's token and sends the user to their home page (success path)", async () => {
    const api = fakeApi({ "POST /auth/login": () => session("project_manager", "org_acme") });
    expect(await signInAction({ email: " PM@Acme.test ", password: pw })).toEqual({ ok: true, data: { redirectTo: "/dashboard" } });
    expect(api.calls[0]).toMatchObject({ method: "POST", path: "/auth/login", body: { email: "pm@acme.test", password: pw } });
    expect(getCookie()).toBe("access.jwt.token");
    expect(getCookie("ws_refresh")).toBe("refresh-token-0123456789");
    // The API sees the browser's address and user agent, for rate limits and the session list.
    expect(api.fetchMock.mock.calls[0][1]?.headers).toMatchObject({ "x-forwarded-for": "203.0.113.7", "user-agent": "vitest" });
  });

  it("honours a safe next path only when the role may open it", async () => {
    fakeApi({ "POST /auth/login": () => session("member", "org_acme") });
    expect(await signInAction({ email: "member@acme.test", password: pw }, "/projects/p_platform")).toMatchObject({ data: { redirectTo: "/projects/p_platform" } });
    expect(await signInAction({ email: "member@acme.test", password: pw }, "/admin")).toMatchObject({ data: { redirectTo: "/dashboard" } });
    expect(await signInAction({ email: "member@acme.test", password: pw }, "//evil.example")).toMatchObject({ data: { redirectTo: "/dashboard" } });
  });

  it("rejects a malformed email without calling the API (invalid input)", async () => {
    const api = fakeApi();
    expect(await signInAction({ email: "nope", password: pw })).toMatchObject({ ok: false, code: "VALIDATION", fieldErrors: { email: expect.any(String) } });
    expect(await signInAction({ email: "pm@acme.test", password: "" })).toMatchObject({ ok: false, code: "VALIDATION", fieldErrors: { password: expect.any(String) } });
    expect(api.calls).toEqual([]);
  });

  it("passes on the API's refusal and a safe message when the API is down (failure path)", async () => {
    fakeApi({ "POST /auth/login": () => apiError(401, "UNAUTHENTICATED", "Email or password is incorrect.") });
    expect(await signInAction({ email: "ghost@acme.test", password: pw })).toEqual({ ok: false, code: "UNAUTHENTICATED", message: "Email or password is incorrect." });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED 127.0.0.1:4000")));
    const down = await signInAction({ email: "pm@acme.test", password: pw });
    expect(down).toMatchObject({ ok: false, code: "INTERNAL" });
    expect(JSON.stringify(down)).not.toContain("ECONNREFUSED");
  });
});

describe("signOutAction", () => {
  it("clears the cookie and goes to /login", async () => {
    await signInAs("u_member");
    await expect(signOutAction()).rejects.toEqual(new RedirectError("/login"));
    expect(getCookie()).toBeUndefined();
  });
});

describe("createProjectAction", () => {
  const valid = { name: "Mobile app", key: "mob", description: "", dueDate: "" };

  it("creates the project through the API as the signed-in user", async () => {
    await signInAs("u_pm");
    const api = fakeApi({ "POST /projects": () => ({ status: 201, body: { data: { id: "prj_1" } } }) });
    expect(await createProjectAction(valid)).toEqual({ ok: true, data: { id: "prj_1" } });
    expect(api.calls[0]).toMatchObject({ body: { name: "Mobile app", key: "MOB", description: "", dueDate: null }, token: expect.stringContaining(".") });
  });

  it("maps the API's field errors and conflicts onto the form", async () => {
    await signInAs("u_pm");
    fakeApi({ "POST /projects": () => apiError(409, "CONFLICT", "A project with key MOB already exists.", { key: "This key is already in use" }) });
    expect(await createProjectAction(valid)).toEqual({ ok: false, code: "CONFLICT", message: "A project with key MOB already exists.", fieldErrors: { key: "This key is already in use" } });
  });

  it("passes on a refusal from the API (authorization)", async () => {
    await signInAs("u_member");
    fakeApi({ "POST /projects": () => apiError(403, "FORBIDDEN", "You don't have permission to create projects.") });
    expect(await createProjectAction(valid)).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });

  it("refuses anonymous callers and invalid input before calling the API", async () => {
    const api = fakeApi();
    expect(await createProjectAction(valid)).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
    await signInAs("u_pm");
    expect(await createProjectAction({ ...valid, key: "1" })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(api.calls).toEqual([]);
  });

  it("hides unexpected server errors", async () => {
    await signInAs("u_pm");
    fakeApi({ "POST /projects": () => apiError(500, "INTERNAL", "relation \"projects\" does not exist") });
    expect(await createProjectAction(valid)).toEqual({ ok: false, code: "INTERNAL", message: "Something went wrong. Try again." });
  });
});

describe("inviteMemberAction", () => {
  it("records an invitation through the API", async () => {
    await signInAs("u_owner");
    const api = fakeApi({ "POST /invitations": () => ({ status: 201, body: { data: { id: "inv_1" } } }) });
    expect(await inviteMemberAction({ email: "New@Acme.test", role: "member" })).toEqual({ ok: true, data: { email: "new@acme.test" } });
    expect(api.calls[0].body).toEqual({ email: "new@acme.test", role: "member" });
  });

  it("rejects an owner role in the form", async () => {
    await signInAs("u_owner");
    expect(await inviteMemberAction({ email: "x@acme.test", role: "org_owner" })).toMatchObject({ ok: false, code: "VALIDATION" });
  });
});

describe("assistantFeedbackAction", () => {
  it("sends the rating and correction for the answer", async () => {
    await signInAs("u_member");
    const api = fakeApi({ "POST /assistant/answers/ans_1/feedback": () => ({ body: { data: { rating: "down", correction: "Two" } } }) });
    expect(await assistantFeedbackAction({ answerId: "ans_1", rating: "down", correction: "Two" })).toEqual({ ok: true, data: { rating: "down", correction: "Two" } });
    expect(api.calls[0].body).toEqual({ rating: "down", correction: "Two" });
  });

  it("rejects an unknown rating", async () => {
    await signInAs("u_member");
    expect(await assistantFeedbackAction({ answerId: "x", rating: "meh" })).toMatchObject({ ok: false, code: "VALIDATION" });
  });
});

describe("assistantDecisionAction", () => {
  it("confirms or dismisses a proposal through the API as the signed-in user", async () => {
    await signInAs("u_member");
    const api = fakeApi({
      "POST /assistant/actions/act_1/confirm": () => ({ body: { data: { status: "confirmed", summary: "s", result: { taskId: "tsk_1", key: "WS-146" } } } }),
      "POST /assistant/actions/act_2/reject": () => ({ body: { data: { status: "rejected", summary: "s", result: null } } }),
    });
    expect(await assistantDecisionAction({ actionId: "act_1", decision: "confirm" })).toMatchObject({ ok: true, data: { result: { key: "WS-146" } } });
    expect(await assistantDecisionAction({ actionId: "act_2", decision: "reject" })).toMatchObject({ ok: true, data: { status: "rejected" } });
    expect(api.calls.map((c) => c.path)).toEqual(["/assistant/actions/act_1/confirm", "/assistant/actions/act_2/reject"]);
  });

  it("passes on the API's refusal and rejects unknown decisions", async () => {
    await signInAs("u_member");
    fakeApi({ "POST /assistant/actions/act_3/confirm": () => apiError(404, "NOT_FOUND", "Proposal not found.") });
    expect(await assistantDecisionAction({ actionId: "act_3", decision: "confirm" })).toEqual({ ok: false, code: "NOT_FOUND", message: "Proposal not found." });
    expect(await assistantDecisionAction({ actionId: "act_3", decision: "approve-everything" })).toMatchObject({ ok: false, code: "VALIDATION" });
  });
});

