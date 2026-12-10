import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { verifyAccessToken } from "./access-token";

const secret = "test-secret-0123456789-abcdefghijklmnop";
const key = new TextEncoder().encode(secret);
const sign = (claims: Record<string, unknown> = {}, { iss = "worksphere-api", aud = "worksphere", exp = "10m", alg = "HS256" } = {}) =>
  new SignJWT({ sid: "ses_1", role: "member", orgId: "org_acme", ...claims }).setProtectedHeader({ alg }).setSubject("u_member").setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(key);

describe("verifyAccessToken", () => {
  it("accepts a valid token and returns its claims", async () => {
    expect(await verifyAccessToken(await sign(), secret)).toMatchObject({ sub: "u_member", sid: "ses_1", role: "member", orgId: "org_acme" });
  });

  it("rejects expired, tampered, foreign and malformed tokens without throwing", async () => {
    const good = await sign();
    for (const token of [
      await sign({}, { exp: "-1s" }),
      good.slice(0, -3) + "abc",
      await sign({}, { iss: "elsewhere" }),
      await sign({}, { aud: "other" }),
      await sign({}, { alg: "HS512" }),
      await sign({ role: "superuser" }),
      await sign({ sid: undefined }),
      "not-a-jwt",
      "",
      null,
    ]) {
      expect(await verifyAccessToken(token, secret)).toBeNull();
    }
    expect(await verifyAccessToken(good, "another-secret-0123456789-abcdefghij")).toBeNull();
  });
});
