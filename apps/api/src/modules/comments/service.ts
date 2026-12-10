import { forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { auditFor } from "../../lib/audit.js";
import { removeCommentKnowledge } from "../../ai/knowledge.js";
import { recordActivity } from "../activity/repository.js";
import { findTaskRow } from "../tasks/repository.js";
import * as repo from "./repository.js";

async function taskOrThrow(ctx: Ctx, taskId: string) {
  const task = await findTaskRow(ctx.db, ctx.user.orgId, taskId);
  if (!task) throw notFound("Task");
  return task;
}

export async function listComments(ctx: Ctx, taskId: string) {
  await taskOrThrow(ctx, taskId);
  return repo.listComments(ctx.db, ctx.user.orgId, taskId);
}

/** `id` lets a caller that may retry (the agent) choose a stable id, so a repeat is detectable. */
export async function addComment(ctx: Ctx, taskId: string, body: string, opts: { id?: string } = {}) {
  const task = await taskOrThrow(ctx, taskId);
  const id = opts.id ?? newId("cmt");
  await ctx.db.transaction(async (tx) => {
    await repo.insertComment(tx, { id, orgId: ctx.user.orgId, taskId, authorId: ctx.user.id, body });
    await recordActivity(tx, ctx, { projectId: task.projectId, taskId, type: "comment.added", data: { commentId: id } });
  });
  return (await repo.findCommentView(ctx.db, ctx.user.orgId, id))!;
}

/** Only the author can edit a comment. */
export async function editComment(ctx: Ctx, id: string, body: string) {
  const comment = await repo.findComment(ctx.db, ctx.user.orgId, id);
  if (!comment) throw notFound("Comment");
  if (comment.authorId !== ctx.user.id) throw forbidden("You can only edit your own comments.");
  await repo.updateComment(ctx.db, ctx.user.orgId, id, { body, updatedAt: new Date() });
  return (await repo.findCommentView(ctx.db, ctx.user.orgId, id))!;
}

/** The author, an owner or a project manager can remove a comment (kept as a soft delete). */
export async function deleteComment(ctx: Ctx, id: string) {
  const comment = await repo.findComment(ctx.db, ctx.user.orgId, id);
  if (!comment) throw notFound("Comment");
  if (comment.authorId !== ctx.user.id && !can(ctx.user.role, "comment:moderate")) throw forbidden("You can only delete your own comments.");
  const task = await findTaskRow(ctx.db, ctx.user.orgId, comment.taskId);
  await ctx.db.transaction(async (tx) => {
    await repo.updateComment(tx, ctx.user.orgId, id, { deletedAt: new Date() });
    await removeCommentKnowledge(tx, ctx.user.orgId, id);
    await recordActivity(tx, ctx, { projectId: task?.projectId, taskId: comment.taskId, type: "comment.deleted", data: { commentId: id } });
    // Moderation (deleting someone else's comment) is worth an audit trail.
    if (comment.authorId !== ctx.user.id) {
      await auditFor(ctx)(tx, { action: "comment.moderated", entityType: "comment", entityId: id, before: { authorId: comment.authorId, body: comment.body } });
    }
  });
}
