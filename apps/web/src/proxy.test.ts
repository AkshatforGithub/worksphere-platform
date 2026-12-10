// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCESS_COOKIE, REFRESH_COOKIE } from "@/lib/auth/config";
import type { Role } from "@/lib/auth/roles";
import { signTestAccessToken } from "../tests/helpers/tokens";
import { proxy } from "./proxy";

type As = { role: Role; orgId: string | null; expiresIn?: string | number } | { raw: string };

async function request(path: string, as?: As, refreshToken?: string) {
  const req = new NextRequest(new URL(path, "http://localhost:3000"));
  if (as && "raw" in as) req.cookies.set(ACCESS_COOKIE, as.raw);
  else if (as) req.cookies.set(ACCESS_COOKIE, await signTestAccessToken({ sub: "u_x", role: as.role, orgId: as.orgId }, as.expiresIn ?? "10m"));
  if (refreshToken) req.cookies.set(REFRESH_COOKIE, refreshToken);
  return proxy(req);
}

afterEach(() => vi.unstubAllGlobals());

const location = (res: Response) => res.headers.get("location");
const member = { role: "member", orgId: "org_acme" } as const;
const admin = { role: "platform_admin", orgId: null } as const;

describe("proxy", () => {
  it("sends anonymous visitors to /login and remembers where they were going", async () => {
    const res = await request("/projects/p_platform?tab=board");
    expect(res.status).toBe(307);
    const url = new URL(location(res)!);
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toBe("/projects/p_platform?tab=board");
  });

  it("blocks a member from the admin console", async () => {
    const res = await request("/admin", member);
    expect(new URL(location(res)!).pathname).toBe("/forbidden");
  });

  it("blocks a member from the owner-only members page", async () => {
    const res = await request("/members", member);
    expect(new URL(location(res)!).pathname).toBe("/forbidden");
  });

  it("lets an admin into the console", async () => {
    const res = await request("/admin", admin);
    expect(location(res)).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("redirects / to the role's home", async () => {
    expect(new URL(location(await request("/", admin))!).pathname).toBe("/admin");
    expect(new URL(location(await request("/", member))!).pathname).toBe("/dashboard");
    expect(new URL(location(await request("/"))!).pathname).toBe("/login");
  });

  it("sends a signed-in user away from /login", async () => {
    expect(new URL(location(await request("/login", member))!).pathname).toBe("/dashboard");
  });

  it("treats a tampered cookie as signed out and clears it", async () => {
    const res = await request("/dashboard", { raw: "eyJzdWIiOiJ1X2FkbWluIn0.forged" });
    expect(new URL(location(res)!).pathname).toBe("/login");
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${ACCESS_COOKIE}=;`));
  });

  it("denies unknown routes to signed-in users", async () => {
    expect(new URL(location(await request("/internal-tools", member))!).pathname).toBe("/forbidden");
  });
});

describe("proxy: silent refresh", () => {
  const renewed = async (role: Role = "member") => ({
    accessToken: await signTestAccessToken({ sub: "u_x", role, orgId: "org_acme" }),
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: "new-refresh-token-0123456789abcdefghijkl",
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    user: { id: "u_x", role, orgId: "org_acme" },
  });
  const stubRefresh = (reply: () => Promise<Response>) => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => reply());
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("swaps an expired access token for new tokens and lets the request through", async () => {
    const tokens = await renewed();
    const fetchMock = stubRefresh(async () => Response.json({ data: tokens }, { status: 201 }));
    const res = await request("/dashboard", { ...member, expiresIn: "-1s" }, "old-refresh-token-0123456789abcdefghijk");
    expect(location(res)).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body).toEqual({ refreshToken: "old-refresh-token-0123456789abcdefghijk" });
    const cookies = res.headers.get("set-cookie") ?? "";
    expect(cookies).toContain(`${ACCESS_COOKIE}=${tokens.accessToken}`);
    expect(cookies).toContain(`${REFRESH_COOKIE}=${tokens.refreshToken}`);
    expect(cookies).toMatch(/HttpOnly/i);
    // The page sees the new token in this same request.
    expect(res.headers.get("x-middleware-request-cookie") ?? res.headers.get("x-middleware-override-headers")).toBeTruthy();
  });

  it("refreshes a token that is about to expire, and not one that is fresh", async () => {
    const fetchMock = stubRefresh(async () => Response.json({ data: await renewed() }, { status: 201 }));
    await request("/dashboard", { ...member, expiresIn: "30s" }, "refresh-token-0123456789abcdefghijklmnop");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await request("/dashboard", { ...member, expiresIn: "10m" }, "refresh-token-0123456789abcdefghijklmnop");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("signs out (and clears both cookies) when the API ends the session", async () => {
    stubRefresh(async () => Response.json({ error: { code: "UNAUTHENTICATED", message: "Your session has ended." } }, { status: 401 }));
    const res = await request("/projects", { ...member, expiresIn: "-1s" }, "revoked-refresh-token-0123456789abcdefgh");
    expect(new URL(location(res)!).pathname).toBe("/login");
    const cookies = res.headers.get("set-cookie") ?? "";
    expect(cookies).toMatch(new RegExp(`${ACCESS_COOKIE}=;`));
    expect(cookies).toMatch(new RegExp(`${REFRESH_COOKIE}=;`));
  });

  it("keeps the cookies when the API is unreachable, so the session survives an outage (failure path)", async () => {
    stubRefresh(async () => Promise.reject(new TypeError("fetch failed")));
    const res = await request("/projects", { ...member, expiresIn: "-1s" }, "refresh-token-0123456789abcdefghijklmnop");
    expect(new URL(location(res)!).pathname).toBe("/login");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("answers JSON 401 for API routes without a session", async () => {
    const res = await request("/api/assistant");
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
  });
});

