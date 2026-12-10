// @vitest-environment node
/**
 * Server actions run for real here (session verification, permission checks,
 * validation, mock store). Only the Next.js cookie jar and redirect are faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getCookie, RedirectError, signInAs, signOut } from "../../tests/helpers/next-mocks";
import { assistantFeedbackAction, createProjectAction, inviteMemberAction, signInAction, signOutAction } from "./actions";
import { db, resetMockDb } from "./mock/db";

vi.mock("next/headers", async () => (await import("../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../tests/helpers/next-mocks")).navigationMock);

const validProject = { name: "Mobile app", key: "mob", description: "", dueDate: "2027-04-01" };

beforeEach(() => {
  resetMockDb();
  signOut();
});

describe("createProjectAction", () => {
  it("creates a project in the caller's organization (success path)", async () => {
    await signInAs("u_pm");
    const result = await createProjectAction(validProject);
    expect(result.ok).toBe(true);
    const created = db.projects.find((p) => p.key === "MOB");
    expect(created).toMatchObject({ orgId: "org_acme", name: "Mobile app", createdBy: "u_pm", dueDate: "2027-04-01" });
  });

  it("refuses a member even though the request is well-formed (authorization)", async () => {
    await signInAs("u_member");
    const result = await createProjectAction(validProject);
    expect(result).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(db.projects.some((p) => p.key === "MOB")).toBe(false);
  });

  it("refuses an anonymous caller", async () => {
    const result = await createProjectAction(validProject);
    expect(result).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("returns field errors for invalid input (validation)", async () => {
    await signInAs("u_owner");
    const result = await createProjectAction({ name: "x", key: "toolongkey1", dueDate: "2026-13-45" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("VALIDATION");
    expect(Object.keys(result.fieldErrors ?? {}).sort()).toEqual(["dueDate", "key", "name"]);
  });

  it("treats empty optional fields sent as null/undefined as 'not set'", async () => {
    await signInAs("u_pm");
    const result = await createProjectAction({ name: "No date project", key: "NDP", description: null, dueDate: null });
    expect(result.ok).toBe(true);
    expect(db.projects.find((p) => p.key === "NDP")).toMatchObject({ description: "", dueDate: null });
    await expect(createProjectAction({ name: "Bare minimum", key: "BARE" })).resolves.toMatchObject({ ok: true });
  });

  it("rejects a non-object payload without crashing", async () => {
    await signInAs("u_owner");
    await expect(createProjectAction("DROP TABLE projects")).resolves.toMatchObject({ ok: false, code: "VALIDATION" });
  });

  it("reports a duplicate key as a conflict (failure path)", async () => {
    await signInAs("u_owner");
    const result = await createProjectAction({ ...validProject, key: "WS" });
    expect(result).toMatchObject({ ok: false, code: "CONFLICT", fieldErrors: { key: "This key is already in use" } });
  });

  it("allows the same key in a different organization (keys are unique per tenant)", async () => {
    await signInAs("u_gowner");
    const result = await createProjectAction({ ...validProject, key: "WS" });
    expect(result.ok).toBe(true);
  });
});

describe("inviteMemberAction", () => {
  it("records an invitation for an owner", async () => {
    await signInAs("u_owner");
    const result = await inviteMemberAction({ email: "  New.Person@Acme.test ", role: "member" });
    expect(result).toEqual({ ok: true, data: { email: "new.person@acme.test" } });
    expect(db.invitations).toHaveLength(1);
    expect(db.invitations[0]).toMatchObject({ orgId: "org_acme", role: "member", invitedBy: "u_owner" });
  });

  it("refuses project managers", async () => {
    await signInAs("u_pm");
    await expect(inviteMemberAction({ email: "a@b.test", role: "member" })).resolves.toMatchObject({ code: "FORBIDDEN" });
  });

  it("does not let an owner invite someone as owner or platform admin", async () => {
    await signInAs("u_owner");
    for (const role of ["org_owner", "platform_admin"]) {
      const result = await inviteMemberAction({ email: "boss@acme.test", role });
      expect(result).toMatchObject({ ok: false, code: "VALIDATION" });
    }
  });

  it("rejects duplicates: existing members and repeat invitations", async () => {
    await signInAs("u_owner");
    await expect(inviteMemberAction({ email: "member@acme.test", role: "member" })).resolves.toMatchObject({ code: "CONFLICT" });
    await inviteMemberAction({ email: "x@acme.test", role: "member" });
    await expect(inviteMemberAction({ email: "X@acme.test", role: "member" })).resolves.toMatchObject({ code: "CONFLICT" });
  });
});

describe("signInAction / signOutAction (mock auth)", () => {
  it("issues a session and sends the user home", async () => {
    const result = await signInAction({ email: "pm@acme.test" });
    expect(result).toEqual({ ok: true, data: { redirectTo: "/dashboard" } });
    expect(getCookie()).toBeTruthy();
  });

  it("honours a safe `next` the role can open, ignores others", async () => {
    await expect(signInAction({ email: "pm@acme.test" }, "/projects/p_platform")).resolves.toMatchObject({
      data: { redirectTo: "/projects/p_platform" },
    });
    await expect(signInAction({ email: "member@acme.test" }, "/admin")).resolves.toMatchObject({
      data: { redirectTo: "/dashboard" },
    });
    await expect(signInAction({ email: "pm@acme.test" }, "//evil.example")).resolves.toMatchObject({
      data: { redirectTo: "/dashboard" },
    });
  });

  it("gives the same generic error for unknown accounts", async () => {
    await expect(signInAction({ email: "nobody@nowhere.test" })).resolves.toEqual({
      ok: false,
      code: "UNAUTHENTICATED",
      message: "We couldn't sign you in with that email.",
    });
    expect(getCookie()).toBeUndefined();
  });

  it("validates the email format", async () => {
    await expect(signInAction({ email: "not-an-email" })).resolves.toMatchObject({ code: "VALIDATION" });
  });

  it("clears the session on sign-out", async () => {
    await signInAs("u_member");
    await expect(signOutAction()).rejects.toThrow(RedirectError);
    expect(getCookie()).toBeUndefined();
  });
});

describe("assistantFeedbackAction", () => {
  const answer = (userId: string, orgId = "org_acme") => ({
    id: `ans_${userId}`, orgId, projectId: "p_platform", userId, provider: "fake", model: "fake-fixture",
    promptVersion: "assistant.v1", status: "completed" as const, latencyMs: 5, createdAt: "2026-12-10T00:00:00Z", feedback: null,
  });

  it("stores a rating and a correction on the caller's own answer", async () => {
    db.assistantAnswers.push(answer("u_member"));
    await signInAs("u_member");
    const result = await assistantFeedbackAction({ answerId: "ans_u_member", rating: "down", correction: "  Two are overdue.  " });
    expect(result).toEqual({ ok: true, data: { rating: "down", correction: "Two are overdue." } });
    expect(db.assistantAnswers[0].feedback).toMatchObject({ rating: "down", correction: "Two are overdue." });
  });

  it("can't rate someone else's answer", async () => {
    db.assistantAnswers.push(answer("u_pm"));
    await signInAs("u_member");
    expect(await assistantFeedbackAction({ answerId: "ans_u_pm", rating: "up" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(db.assistantAnswers[0].feedback).toBeNull();
  });

  it("rejects an unknown rating", async () => {
    await signInAs("u_member");
    expect(await assistantFeedbackAction({ answerId: "x", rating: "meh" })).toMatchObject({ ok: false, code: "VALIDATION" });
  });
});
