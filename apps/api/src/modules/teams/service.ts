import { isUniqueViolation } from "../../lib/db-errors.js";
import { AppError, conflict, forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { recordActivity } from "../activity/repository.js";
import { isMember } from "../organizations/repository.js";
import * as repo from "./repository.js";

const assertManage = (ctx: Ctx) => {
  if (!can(ctx.user.role, "team:manage")) throw forbidden("Only owners and project managers can manage teams.");
};
const duplicateName = isUniqueViolation;

export const listTeams = (ctx: Ctx) => repo.listTeams(ctx.db, ctx.user.orgId);

export async function getTeam(ctx: Ctx, id: string) {
  const team = await repo.findTeam(ctx.db, ctx.user.orgId, id);
  if (!team) throw notFound("Team");
  return { ...team, members: await repo.listTeamMembers(ctx.db, team.id) };
}

export async function createTeam(ctx: Ctx, name: string) {
  assertManage(ctx);
  try {
    return await ctx.db.transaction(async (tx) => {
      const team = await repo.insertTeam(tx, { id: newId("team"), orgId: ctx.user.orgId, name });
      await recordActivity(tx, ctx, { type: "team.created", data: { teamId: team.id, name } });
      return team;
    });
  } catch (err) {
    if (duplicateName(err)) throw conflict(`A team called ${name} already exists.`, { name: "Name already in use" });
    throw err;
  }
}

export async function renameTeam(ctx: Ctx, id: string, name: string) {
  assertManage(ctx);
  try {
    const team = await repo.renameTeam(ctx.db, ctx.user.orgId, id, name);
    if (!team) throw notFound("Team");
    return team;
  } catch (err) {
    if (duplicateName(err)) throw conflict(`A team called ${name} already exists.`, { name: "Name already in use" });
    throw err;
  }
}

export async function deleteTeam(ctx: Ctx, id: string) {
  assertManage(ctx);
  if (!(await repo.deleteTeam(ctx.db, ctx.user.orgId, id))) throw notFound("Team");
}

export async function addMember(ctx: Ctx, teamId: string, userId: string) {
  assertManage(ctx);
  if (!(await repo.findTeam(ctx.db, ctx.user.orgId, teamId))) throw notFound("Team");
  // Only people in the same organization can join its teams.
  if (!(await isMember(ctx.db, ctx.user.orgId, userId))) throw new AppError("VALIDATION", "That person isn't in this organization.", { userId: "Not a member" });
  await repo.addTeamMember(ctx.db, ctx.user.orgId, teamId, userId);
  return getTeam(ctx, teamId);
}

export async function removeMember(ctx: Ctx, teamId: string, userId: string) {
  assertManage(ctx);
  if (!(await repo.removeTeamMember(ctx.db, ctx.user.orgId, teamId, userId))) throw notFound("Team member");
}
