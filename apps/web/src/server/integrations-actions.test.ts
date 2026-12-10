// @vitest-environment node
/**
 * Integration server actions (A08) run for real against a faked API: input
 * checks before the API is called, the signed-in user's token, error mapping.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, fakeApi } from "../../tests/helpers/fake-api";
import { signInAs, signOut } from "../../tests/helpers/next-mocks";
import { assistantDecisionAction, completeUploadAction, createApiTokenAction, revokeCalendarFeedAction, rotateCalendarFeedAction, startUploadAction } from "./actions";

vi.mock("next/headers", async () => (await import("../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../tests/helpers/next-mocks")).navigationMock);

beforeEach(() => signOut());
afterEach(() => vi.unstubAllGlobals());

const sha = "a".repeat(64);

describe("uploads", () => {
  it("asks the API for a signed upload as the user (success path)", async () => {
    await signInAs("u_member");
    const api = fakeApi({
      "POST /tasks/t1/attachments": () => ({ status: 201, body: { data: { attachment: { id: "att_1" }, upload: { url: "http://s3.test/x", method: "PUT", headers: {}, expiresAt: "2099-01-01T00:00:00Z" } } } }),
    });
    const res = await startUploadAction({ taskId: "t1", fileName: "a.pdf", contentType: "application/pdf", sizeBytes: 10, sha256: sha });
    expect(res).toMatchObject({ ok: true, data: { attachment: { id: "att_1" } } });
    expect(api.calls.at(-1)).toMatchObject({ method: "POST", path: "/tasks/t1/attachments", body: { fileName: "a.pdf", contentType: "application/pdf", sizeBytes: 10, sha256: sha }, token: expect.any(String) });
  });

  it("checks input before calling the API (invalid input)", async () => {
    await signInAs("u_member");
    const api = fakeApi();
    expect(await startUploadAction({ taskId: "t1", fileName: "a.pdf", contentType: "application/pdf", sizeBytes: 0, sha256: sha })).toMatchObject({ ok: false, code: "VALIDATION", fieldErrors: { sizeBytes: "The file is empty" } });
    expect(await startUploadAction({ taskId: "t1", fileName: "a.pdf", contentType: "application/pdf", sizeBytes: 1, sha256: "nope" })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(api.calls.filter((c) => c.path !== "/me")).toEqual([]);
  });

  it("shows 'not uploaded yet' and checksum problems in the API's words (failure path)", async () => {
    await signInAs("u_member");
    fakeApi({
      "POST /attachments/att_1/complete": () => apiError(412, "PRECONDITION_FAILED", "The file hasn't arrived yet. Upload it, then try again."),
      "POST /attachments/att_2/complete": () => apiError(409, "CONFLICT", "The uploaded file doesn't match its size or checksum. Try uploading it again."),
    });
    expect(await completeUploadAction({ attachmentId: "att_1" })).toEqual({ ok: false, code: "CONFLICT", message: "The file hasn't arrived yet. Upload it, then try again." });
    expect(await completeUploadAction({ attachmentId: "att_2" })).toMatchObject({ ok: false, code: "CONFLICT", message: expect.stringContaining("checksum") });
  });

  it("refuses when signed out (boundary)", async () => {
    fakeApi();
    expect(await startUploadAction({ taskId: "t1", fileName: "a.pdf", contentType: "application/pdf", sizeBytes: 1, sha256: sha })).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
  });
});

describe("calendar, tokens and undo", () => {
  it("creates and turns off the calendar link", async () => {
    await signInAs("u_member");
    const api = fakeApi({ "POST /me/calendar-feed": () => ({ status: 201, body: { data: { url: "http://api.test/api/v1/calendar/wscal_x.ics" } } }), "DELETE /me/calendar-feed": () => ({ status: 204 }) });
    expect(await rotateCalendarFeedAction()).toEqual({ ok: true, data: { url: "http://api.test/api/v1/calendar/wscal_x.ics" } });
    expect(await revokeCalendarFeedAction()).toEqual({ ok: true, data: { revoked: true } });
    expect(api.calls.filter((c) => c.path !== "/me").map((c) => `${c.method} ${c.path}`)).toEqual(["POST /me/calendar-feed", "DELETE /me/calendar-feed"]);
  });

  it("validates token requests and sends only known scopes", async () => {
    await signInAs("u_member");
    const api = fakeApi({ "POST /me/api-tokens": ({ body }) => ({ status: 201, body: { data: { id: "tok_1", token: "wsp_x", ...(body as object) } } }) });
    expect(await createApiTokenAction({ name: "", scopes: ["tasks:read"], expiresInDays: 30 })).toMatchObject({ ok: false, fieldErrors: { name: expect.any(String) } });
    expect(await createApiTokenAction({ name: "x", scopes: ["admin"], expiresInDays: 30 })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await createApiTokenAction({ name: "laptop", scopes: ["tasks:read"], expiresInDays: 30 })).toMatchObject({ ok: true, data: { token: "wsp_x" } });
    expect(api.calls.filter((c) => c.path === "/me/api-tokens")).toHaveLength(1);
  });

  it("undoes a confirmed change through the API", async () => {
    await signInAs("u_member");
    const api = fakeApi({ "POST /assistant/actions/act_1/undo": () => ({ body: { data: { status: "undone", summary: "s", result: null } } }) });
    expect(await assistantDecisionAction({ actionId: "act_1", decision: "undo" })).toMatchObject({ ok: true, data: { status: "undone" } });
    expect(api.calls.at(-1)?.path).toBe("/assistant/actions/act_1/undo");
  });
});
