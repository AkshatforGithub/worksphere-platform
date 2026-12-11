import { isUniqueViolation } from "../../lib/db-errors.js";
import { conflict, forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { auditFor } from "../../lib/audit.js";
import { recordActivity } from "../activity/repository.js";
import * as repo from "./repository.js";

const INVITE_TTL_DAYS = 7;

function assertCanInvite(ctx: Ctx) {
  if (!can(ctx.user.role, "member:invite")) throw forbidden("Only organization owners can manage invitations.");
}

export async function listInvitations(ctx: Ctx) {
  assertCanInvite(ctx);
  return repo.listPending(ctx.db, ctx.user.orgId);
}

/** Records an invitation. Emails are sent from Assessment 08. */
export async function inviteMember(ctx: Ctx, input: { email: string; role: "project_manager" | "member" | "auditor" }) {
  assertCanInvite(ctx);
  if (await repo.isAlreadyMember(ctx.db, ctx.user.orgId, input.email)) {
    throw conflict(`${input.email} is already a member.`, { email: "Already a member of this organization" });
  }
  try {
    return await ctx.db.transaction(async (tx) => {
      const invitation = await repo.insertInvitation(tx, {
        id: newId("inv"),
        orgId: ctx.user.orgId,
        email: input.email,
        role: input.role,
        invitedBy: ctx.user.id,
        expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
      });
      await recordActivity(tx, ctx, { type: "invitation.created", data: { email: input.email, role: input.role } });
      await auditFor(ctx)(tx, { action: "invitation.created", entityType: "invitation", entityId: invitation.id, after: { email: input.email, role: input.role } });
      return invitation;
    });
  } catch (err) {
    // The partial unique index allows only one pending invitation per email.
    if (isUniqueViolation(err)) {
      throw conflict(`${input.email} already has a pending invitation.`, { email: "Already invited" });
    }
    throw err;
  }
}

export async function revokeInvitation(ctx: Ctx, id: string) {
  assertCanInvite(ctx);
  return ctx.db.transaction(async (tx) => {
    const row = await repo.revokeInvitation(tx, ctx.user.orgId, id);
    if (!row) throw notFound("Invitation");
    await recordActivity(tx, ctx, { type: "invitation.revoked", data: { email: row.email } });
    await auditFor(ctx)(tx, { action: "invitation.revoked", entityType: "invitation", entityId: id, before: { status: "pending" }, after: { status: "revoked" } });
    return row;
  });
}
