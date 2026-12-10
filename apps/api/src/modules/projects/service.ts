import { isUniqueViolation } from "../../lib/db-errors.js";
import type { z } from "zod";
import { conflict, forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { toPage } from "../../lib/pagination.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { auditFor } from "../../lib/audit.js";
import { revokeProjectKnowledge } from "../../ai/knowledge.js";
import { recordActivity } from "../activity/repository.js";
import * as repo from "./repository.js";
import type { createProjectBody, listProjectsQuery, updateProjectBody } from "./schemas.js";

export async function listProjects(ctx: Ctx, query: z.infer<typeof listProjectsQuery>) {
  const { page, pageSize, includeArchived, ...filter } = query;
  const { rows, total } = await repo.listProjects(ctx.db, ctx.user.orgId, { ...filter, includeArchived: includeArchived === "true" }, { page, pageSize });
  return toPage(rows, total, { page, pageSize });
}

/** Another organization's project is reported as missing, not forbidden, so its existence isn't revealed. */
export async function getProject(ctx: Ctx, id: string) {
  const project = await repo.findProject(ctx.db, ctx.user.orgId, id);
  if (!project) throw notFound("Project");
  return project;
}

export async function createProject(ctx: Ctx, input: z.infer<typeof createProjectBody>) {
  if (!can(ctx.user.role, "project:create")) throw forbidden("You don't have permission to create projects.");
  const id = newId("prj");
  try {
    await ctx.db.transaction(async (tx) => {
      await repo.insertProject(tx, { id, orgId: ctx.user.orgId, createdBy: ctx.user.id, ...input });
      await recordActivity(tx, ctx, { projectId: id, type: "project.created", data: { name: input.name, key: input.key } });
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict(`A project with key ${input.key} already exists.`, { key: "This key is already in use" });
    }
    throw err;
  }
  return getProject(ctx, id);
}

export async function updateProject(ctx: Ctx, id: string, input: z.infer<typeof updateProjectBody>) {
  if (!can(ctx.user.role, "project:update")) throw forbidden("You don't have permission to edit projects.");
  await ctx.db.transaction(async (tx) => {
    if (!(await repo.updateProject(tx, ctx.user.orgId, id, input))) throw notFound("Project");
    await recordActivity(tx, ctx, { projectId: id, type: "project.updated", data: { fields: Object.keys(input) } });
  });
  return getProject(ctx, id);
}

export async function archiveProject(ctx: Ctx, id: string) {
  if (!can(ctx.user.role, "project:archive")) throw forbidden("Only organization owners can archive projects.");
  await ctx.db.transaction(async (tx) => {
    if (!(await repo.updateProject(tx, ctx.user.orgId, id, { archivedAt: new Date() }))) throw notFound("Project");
    await recordActivity(tx, ctx, { projectId: id, type: "project.archived" });
    await revokeProjectKnowledge(tx, ctx.user.orgId, id);
    await auditFor(ctx)(tx, { action: "project.archived", entityType: "project", entityId: id, before: { archived: false }, after: { archived: true } });
  });
}
