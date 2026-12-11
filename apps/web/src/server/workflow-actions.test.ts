// @vitest-environment node
/** The workflow rule actions: form values → API body, and API errors → form errors. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, fakeApi } from "../../tests/helpers/fake-api";
import { signInAs, signOut } from "../../tests/helpers/next-mocks";
import { createWorkflowRuleAction, setWorkflowRuleEnabledAction } from "./actions";

vi.mock("next/headers", async () => (await import("../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../tests/helpers/next-mocks")).navigationMock);

beforeEach(() => signOut());
afterEach(() => vi.unstubAllGlobals());

const values = { name: "Escalate reviews", trigger: "task.status_changed", status: "review", priority: "", actionType: "notify", target: "owners", message: "" };

describe("createWorkflowRuleAction", () => {
  it("sends the API's rule shape: only the conditions that were set, and the chosen action", async () => {
    await signInAs("u_pm");
    const api = fakeApi({ "POST /projects/p_platform/workflow-rules": () => ({ status: 201, body: { data: { id: "wfr_1", name: "Escalate reviews" } } }) });
    expect(await createWorkflowRuleAction({ projectId: "p_platform", values })).toMatchObject({ ok: true, data: { id: "wfr_1" } });
    expect(api.calls[0]!.body).toEqual({
      name: "Escalate reviews",
      trigger: "task.status_changed",
      conditions: { status: "review" },
      action: { type: "notify", target: "owners" },
    });
  });

  it("checks the form before calling the API (invalid input)", async () => {
    await signInAs("u_pm");
    const api = fakeApi();
    const res = await createWorkflowRuleAction({ projectId: "p_platform", values: { ...values, name: "x", actionType: "assign", userId: "" } });
    expect(res).toMatchObject({ ok: false, code: "VALIDATION", fieldErrors: { name: expect.any(String), userId: "Choose who gets the task" } });
    expect(api.calls).toHaveLength(0);
  });

  it("maps the API's nested field errors onto the form's fields", async () => {
    await signInAs("u_pm");
    fakeApi({ "POST /projects/p_platform/workflow-rules": () => apiError(400, "VALIDATION", "Some fields are invalid.", { "action.userId": "Not a member who can be assigned tasks" }) });
    const res = await createWorkflowRuleAction({ projectId: "p_platform", values: { ...values, actionType: "assign", userId: "u_gone" } });
    expect(res).toMatchObject({ ok: false, fieldErrors: { userId: "Not a member who can be assigned tasks" } });
  });

  it("passes on the API's refusal for roles that can't manage rules (authorization)", async () => {
    await signInAs("u_member");
    fakeApi({ "POST /projects/p_platform/workflow-rules": () => apiError(403, "FORBIDDEN", "Only owners and project managers can manage workflow rules.") });
    expect(await createWorkflowRuleAction({ projectId: "p_platform", values })).toEqual({
      ok: false,
      code: "FORBIDDEN",
      message: "Only owners and project managers can manage workflow rules.",
    });
  });

  it("asks a signed-out person to sign in again", async () => {
    fakeApi();
    expect(await createWorkflowRuleAction({ projectId: "p_platform", values })).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
  });
});

describe("setWorkflowRuleEnabledAction", () => {
  it("reports a stale version as a conflict (failure path)", async () => {
    await signInAs("u_pm");
    fakeApi({ "PATCH /workflow-rules/wfr_1": () => apiError(409, "CONFLICT", "Someone else changed this rule. Reload it and try again.") });
    expect(await setWorkflowRuleEnabledAction({ ruleId: "wfr_1", version: 1, enabled: false })).toMatchObject({ ok: false, code: "CONFLICT" });
  });
});
