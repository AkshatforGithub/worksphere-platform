import { describe, expect, it } from "vitest";
import { canAccess, homeFor, navFor, safeNextPath } from "./access";
import { can, ROLES, type Role } from "./roles";

describe("canAccess (route policy)", () => {
  const matrix: [Role, string, boolean][] = [
    ["platform_admin", "/admin", true],
    ["platform_admin", "/dashboard", false],
    ["org_owner", "/admin", false],
    ["org_owner", "/members", true],
    ["org_owner", "/projects/p_platform", true],
    ["project_manager", "/members", false],
    ["project_manager", "/projects", true],
    ["member", "/admin", false],
    ["member", "/members", false],
    ["member", "/my-tasks", true],
    ["member", "/dashboard", true],
    ["member", "/audit", false],
    ["org_owner", "/audit", true],
    ["auditor", "/audit", true],
    ["auditor", "/projects/p_platform/rules", true],
    ["auditor", "/members", false],
    ["auditor", "/my-tasks", false],
    ["auditor", "/integrations", false],
    ["auditor", "/api/assistant", false],
    ["auditor", "/api/attachments/att_1/download", true],
  ];

  it.each(matrix)("%s → %s is %s", (role, path, expected) => {
    expect(canAccess(role, path)).toBe(expected);
  });

  it("denies unknown paths by default", () => {
    for (const role of ROLES) expect(canAccess(role, "/secret-new-page")).toBe(false);
  });

  it("does not treat a prefix lookalike as a match", () => {
    expect(canAccess("org_owner", "/administrator")).toBe(false);
    expect(canAccess("member", "/members-export")).toBe(false);
  });

  it("allows public pages for everyone", () => {
    for (const role of ROLES) {
      expect(canAccess(role, "/login")).toBe(true);
      expect(canAccess(role, "/forbidden")).toBe(true);
    }
  });
});

describe("navFor (role-specific navigation)", () => {
  it("only lists pages the role can open", () => {
    for (const role of ROLES) {
      for (const item of navFor(role)) expect(canAccess(role, item.href)).toBe(true);
    }
  });

  it("shows Members to owners only", () => {
    expect(navFor("org_owner").map((i) => i.href)).toContain("/members");
    expect(navFor("project_manager").map((i) => i.href)).not.toContain("/members");
    expect(navFor("member").map((i) => i.href)).not.toContain("/members");
  });

  it("gives auditors a read-only set of pages", () => {
    expect(navFor("auditor").map((i) => i.href)).toEqual(["/dashboard", "/projects", "/audit"]);
  });

  it("gives platform admins the console only", () => {
    expect(navFor("platform_admin").map((i) => i.href)).toEqual(["/admin"]);
  });
});

describe("homeFor / safeNextPath", () => {
  it("sends admins to the console and everyone else to the dashboard", () => {
    expect(homeFor("platform_admin")).toBe("/admin");
    expect(homeFor("member")).toBe("/dashboard");
  });

  it.each(["//evil.example", "https://evil.example", "/\\evil.example", "javascript:alert(1)", "", null])(
    "rejects unsafe redirect target %j",
    (value) => {
      expect(safeNextPath(value)).toBeNull();
    },
  );

  it("accepts same-site paths", () => {
    expect(safeNextPath("/projects/p_platform?tab=board")).toBe("/projects/p_platform?tab=board");
  });
});

describe("can (action permissions)", () => {
  it("lets owners and PMs create projects but not members", () => {
    expect(can("org_owner", "project:create")).toBe(true);
    expect(can("project_manager", "project:create")).toBe(true);
    expect(can("member", "project:create")).toBe(false);
    expect(can("platform_admin", "project:create")).toBe(false);
  });

  it("lets only owners invite", () => {
    expect(ROLES.filter((r) => can(r, "member:invite"))).toEqual(["org_owner"]);
  });
});
