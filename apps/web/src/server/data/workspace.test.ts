// @vitest-environment node
/** Tenant isolation and role checks in the data layer (the authoritative server-side gate). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, RedirectError, setRawCookie, signInAs, signOut } from "../../../tests/helpers/next-mocks";
import { db, resetMockDb } from "../mock/db";
import { getProjectWithTasks, listMembers, listMyTasks, listOrganizations, listProjects } from "./workspace";

vi.mock("next/headers", async () => (await import("../../../tests/helpers/next-mocks")).headersMock);
vi.mock("next/navigation", async () => (await import("../../../tests/helpers/next-mocks")).navigationMock);

beforeEach(() => {
  resetMockDb();
  signOut();
});

describe("tenant isolation", () => {
  it("lists only the caller's organization's projects", async () => {
    await signInAs("u_member");
    const projects = await listProjects();
    expect(projects.length).toBeGreaterThan(0);
    expect(projects.every((p) => p.orgId === "org_acme")).toBe(true);
    expect(projects.map((p) => p.id)).not.toContain("p_fleet");
  });

  it("returns 404 (not 403) for another organization's project id", async () => {
    await signInAs("u_owner");
    await expect(getProjectWithTasks("p_fleet")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lets the other organization open its own project", async () => {
    await signInAs("u_gowner");
    const { project, tasks } = await getProjectWithTasks("p_fleet");
    expect(project.orgId).toBe("org_globex");
    expect(tasks.every((t) => t.orgId === "org_globex")).toBe(true);
  });

  it("my tasks only contains tasks assigned to me in my org", async () => {
    await signInAs("u_member");
    const tasks = await listMyTasks();
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((t) => t.assigneeId === "u_member" && t.orgId === "org_acme")).toBe(true);
  });

  it("member lists never leak users from other organizations", async () => {
    await signInAs("u_owner");
    const { members } = await listMembers();
    expect(members.length).toBeGreaterThan(0);
    expect(members.every((m) => db.users.find((u) => u.id === m.id)?.orgId === "org_acme")).toBe(true);
    expect(members.map((m) => m.email)).not.toContain("owner@globex.test");
  });
});

describe("role checks in loaders", () => {
  it("redirects a member away from the members list", async () => {
    await signInAs("u_member");
    await expect(listMembers()).rejects.toMatchObject({ url: "/forbidden" });
  });

  it("only platform admins can list organizations", async () => {
    await signInAs("u_owner");
    await expect(listOrganizations()).rejects.toMatchObject({ url: "/forbidden" });
    await signInAs("u_admin");
    const orgs = await listOrganizations();
    expect(orgs.map((o) => o.id).sort()).toEqual(["org_acme", "org_globex"]);
  });

  it("a platform admin has no organization, so workspace loaders refuse them", async () => {
    await signInAs("u_admin");
    await expect(listProjects()).rejects.toMatchObject({ url: "/forbidden" });
  });

  it("anonymous and forged sessions are sent to /login", async () => {
    await expect(listProjects()).rejects.toBeInstanceOf(RedirectError);
    setRawCookie("forged.value");
    await expect(listProjects()).rejects.toMatchObject({ url: "/login" });
  });

  it("a valid token for a user whose role changed is no longer accepted", async () => {
    await signInAs("u_member");
    db.users.find((u) => u.id === "u_member")!.role = "project_manager";
    await expect(listProjects()).rejects.toMatchObject({ url: "/login" });
  });
});
