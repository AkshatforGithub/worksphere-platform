import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeApp, pool, resetDb } from "../../test/helpers.js";

const app = makeApp();
beforeEach(resetDb);
afterAll(() => pool.end());

describe("invitations", () => {
  it("lets owners invite, list and revoke (success path)", async () => {
    const res = await as(app, "u_owner").post("/api/v1/invitations").send({ email: "New.Hire@Acme.test", role: "member" });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ email: "new.hire@acme.test", status: "pending" });
    expect((await as(app, "u_owner").get("/api/v1/invitations")).body.data).toHaveLength(1);
    expect((await as(app, "u_owner").delete(`/api/v1/invitations/${res.body.data.id}`)).body.data.status).toBe("revoked");
    // Once revoked, the same email can be invited again.
    expect((await as(app, "u_owner").post("/api/v1/invitations").send({ email: "new.hire@acme.test", role: "member" })).status).toBe(201);
  });

  it("rejects existing members, duplicate invites and owner invites", async () => {
    const member = await as(app, "u_owner").post("/api/v1/invitations").send({ email: "member@acme.test", role: "member" });
    expect(member.status).toBe(409);
    await as(app, "u_owner").post("/api/v1/invitations").send({ email: "twice@acme.test", role: "member" });
    const twice = await as(app, "u_owner").post("/api/v1/invitations").send({ email: "twice@acme.test", role: "project_manager" });
    expect(twice.status).toBe(409);
    expect(twice.body.error.details).toEqual({ email: "Already invited" });
    expect((await as(app, "u_owner").post("/api/v1/invitations").send({ email: "boss@acme.test", role: "org_owner" })).status).toBe(400);
  });

  it("is owner-only and scoped to the organization (authorization)", async () => {
    expect((await as(app, "u_pm").post("/api/v1/invitations").send({ email: "x@acme.test", role: "member" })).status).toBe(403);
    const inv = await as(app, "u_owner").post("/api/v1/invitations").send({ email: "x@acme.test", role: "member" });
    expect((await as(app, "u_gowner").delete(`/api/v1/invitations/${inv.body.data.id}`)).status).toBe(404);
  });
});

describe("teams and organization", () => {
  it("manages teams within the organization", async () => {
    const team = await as(app, "u_pm").post("/api/v1/teams").send({ name: "Design" });
    expect(team.status).toBe(201);
    expect((await as(app, "u_pm").post("/api/v1/teams").send({ name: "design" })).status).toBe(409);
    const added = await as(app, "u_pm").put(`/api/v1/teams/${team.body.data.id}/members/u_ravi`);
    expect(added.body.data.members.map((m: { id: string }) => m.id)).toEqual(["u_ravi"]);
    const outsider = await as(app, "u_pm").put(`/api/v1/teams/${team.body.data.id}/members/u_gmember`);
    expect(outsider.status).toBe(400);
    expect((await as(app, "u_member").post("/api/v1/teams").send({ name: "Mine" })).status).toBe(403);
    expect((await as(app, "u_gowner").get(`/api/v1/teams/${team.body.data.id}`)).status).toBe(404);
    expect((await as(app, "u_member").get("/api/v1/teams")).body.data.map((t: { name: string }) => t.name)).toEqual(["Core platform", "Design"]);
  });

  it("shows members and lets only the owner rename the organization", async () => {
    expect((await as(app, "u_member").get("/api/v1/members")).body.data).toHaveLength(5);
    expect((await as(app, "u_pm").patch("/api/v1/organizations/current").send({ name: "Acme" })).status).toBe(403);
    expect((await as(app, "u_owner").patch("/api/v1/organizations/current").send({ name: "Acme Robotics Ltd" })).body.data.name).toBe("Acme Robotics Ltd");
  });

  it("gives platform admins the cross-tenant list and nobody else", async () => {
    const res = await as(app, "u_admin").get("/api/v1/organizations");
    expect(res.body.data.map((o: { slug: string; members: number }) => [o.slug, o.members])).toEqual([["acme", 5], ["globex", 2]]);
    expect((await as(app, "u_owner").get("/api/v1/organizations")).status).toBe(403);
  });
});
