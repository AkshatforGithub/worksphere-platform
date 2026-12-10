// @vitest-environment node
import { describe, expect, it } from "vitest";
import { signSession, verifySession, type SessionPayload } from "./session-token";

const SECRET = "test-secret-0123456789-abcdefghijklmnop";
const now = Date.UTC(2026, 11, 10, 12, 0, 0);
const payload: SessionPayload = { sub: "u_member", role: "member", orgId: "org_acme", exp: now / 1000 + 3600 };

describe("session tokens", () => {
  it("round-trips a valid token", async () => {
    const token = await signSession(payload, SECRET);
    await expect(verifySession(token, SECRET, now)).resolves.toEqual(payload);
  });

  it("rejects a token whose payload was edited (role escalation attempt)", async () => {
    const token = await signSession(payload, SECRET);
    const [, sig] = token.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ ...payload, role: "platform_admin" })).toString("base64url");
    await expect(verifySession(`${forgedBody}.${sig}`, SECRET, now)).resolves.toBeNull();
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await signSession(payload, "another-secret-0123456789-abcdefghijk");
    await expect(verifySession(token, SECRET, now)).resolves.toBeNull();
  });

  it("rejects an expired token", async () => {
    const token = await signSession(payload, SECRET);
    await expect(verifySession(token, SECRET, (payload.exp + 1) * 1000)).resolves.toBeNull();
  });

  it.each([undefined, null, "", "garbage", "a.b.c", "!!!.???", "e30.e30"])("returns null for malformed input %j", async (bad) => {
    await expect(verifySession(bad, SECRET, now)).resolves.toBeNull();
  });

  it("refuses to work with a short secret", async () => {
    await expect(signSession(payload, "short")).rejects.toThrow(/at least 32/);
  });
});
