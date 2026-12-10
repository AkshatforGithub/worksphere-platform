import type { z } from "zod";
import { forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { recordActivity } from "../activity/repository.js";
import { getProject } from "../projects/service.js";
import * as repo from "./repository.js";
import type { createMilestoneBody, updateMilestoneBody } from "./schemas.js";

const progress = <T extends { totalTasks: number; doneTasks: number }>(m: T) => ({
  ...m,
  progress: m.totalTasks ? Math.round((100 * m.doneTasks) / m.totalTasks) : 0,
});
const assertManage = (ctx: Ctx) => {
  if (!can(ctx.user.role, "milestone:manage")) throw forbidden("Only owners and project managers can manage milestones.");
};

export async function listMilestones(ctx: Ctx, projectId: string) {
  await getProject(ctx, projectId);
  return (await repo.listMilestones(ctx.db, ctx.user.orgId, projectId)).map(progress);
}

export async function createMilestone(ctx: Ctx, projectId: string, input: z.infer<typeof createMilestoneBody>) {
  assertManage(ctx);
  await getProject(ctx, projectId);
  const id = newId("ms");
  await ctx.db.transaction(async (tx) => {
    await repo.insertMilestone(tx, { id, orgId: ctx.user.orgId, projectId, ...input });
    await recordActivity(tx, ctx, { projectId, type: "milestone.created", data: { milestoneId: id, name: input.name } });
  });
  return progress((await repo.findMilestone(ctx.db, ctx.user.orgId, id))!);
}

export async function updateMilestone(ctx: Ctx, id: string, input: z.infer<typeof updateMilestoneBody>) {
  assertManage(ctx);
  await ctx.db.transaction(async (tx) => {
    const row = await repo.updateMilestone(tx, ctx.user.orgId, id, input);
    if (!row) throw notFound("Milestone");
    await recordActivity(tx, ctx, { projectId: row.projectId, type: "milestone.updated", data: { milestoneId: id, fields: Object.keys(input) } });
  });
  return progress((await repo.findMilestone(ctx.db, ctx.user.orgId, id))!);
}

export async function deleteMilestone(ctx: Ctx, id: string) {
  assertManage(ctx);
  await ctx.db.transaction(async (tx) => {
    const row = await repo.deleteMilestone(tx, ctx.user.orgId, id);
    if (!row) throw notFound("Milestone");
    await recordActivity(tx, ctx, { projectId: row.projectId, type: "milestone.deleted", data: { milestoneId: id } });
  });
}
