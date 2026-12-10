// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "@/lib/auth/config";
import { signSession } from "@/lib/auth/session-token";
import type { Role } from "@/lib/auth/roles";
import { proxy } from "./proxy";

async function request(path: string, as?: { role: Role; orgId: string | null } | { raw: string }) {
  const req = new NextRequest(new URL(path, "http://localhost:3000"));
  if (as && "raw" in as) req.cookies.set(SESSION_COOKIE, as.raw);
  else if (as) {
    const token = await signSession(
      { sub: "u_x", role: as.role, orgId: as.orgId, exp: Math.floor(Date.now() / 1000) + 600 },
      process.env.SESSION_SECRET!,
    );
    req.cookies.set(SESSION_COOKIE, token);
  }
  return proxy(req);
}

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
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${SESSION_COOKIE}=;`));
  });

  it("denies unknown routes to signed-in users", async () => {
    expect(new URL(location(await request("/internal-tools", member))!).pathname).toBe("/forbidden");
  });
});
