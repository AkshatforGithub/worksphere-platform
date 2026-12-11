// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { canAccess } from "@/lib/auth/access";
import { ROLES } from "@/lib/auth/roles";

vi.mock("next/server", () => ({ connection: async () => {} }));
const { GET } = await import("./route");

describe("GET /api/health", () => {
  it("answers ok without a session and is never cached", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("is public, so health checks don't need a token", () => {
    for (const role of ROLES) expect(canAccess(role, "/api/health")).toBe(true);
  });
});
