import type { Db } from "../../db/client.js";
import { forbidden, notFound } from "../../lib/errors.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { auditFor } from "../../lib/audit.js";
import { recordActivity } from "../activity/repository.js";
import * as repo from "./repository.js";

export const listOrganizations = (db: Db) => repo.listAllOrganizations(db);

export async function getCurrentOrganization(ctx: Ctx) {
  const org = await repo.findOrganization(ctx.db, ctx.user.orgId);
  if (!org) throw notFound("Organization");
  return org;
}

export async function renameOrganization(ctx: Ctx, name: string) {
  if (!can(ctx.user.role, "org:update")) throw forbidden();
  return ctx.db.transaction(async (tx) => {
    const before = await repo.findOrganization(tx, ctx.user.orgId);
    const org = await repo.updateOrganizationName(tx, ctx.user.orgId, name);
    await auditFor(ctx)(tx, { action: "organization.renamed", entityType: "organization", entityId: org.id, before: { name: before?.name }, after: { name } });
    await recordActivity(tx, ctx, { type: "organization.renamed", data: { name } });
    return org;
  });
}

export const listMembers = (ctx: Ctx) => repo.listMembers(ctx.db, ctx.user.orgId);
