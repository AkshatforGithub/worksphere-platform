/**
 * Task attachments. The API never holds the bytes on the way in: it records a
 * pending attachment, hands out a short-lived signed upload URL, and when the
 * uploader says they're done it reads the object back and checks the size and
 * SHA-256 they announced. Only then does the file appear on the task.
 */
import { AppError, conflict, forbidden, notFound } from "../../lib/errors.js";
import { auditFor } from "../../lib/audit.js";
import { newId } from "../../lib/ids.js";
import type { Logger } from "../../lib/logger.js";
import { can } from "../../lib/permissions.js";
import { sha256Hex, type ObjectStore } from "../../integrations/storage.js";
import type { Ctx } from "../../types.js";
import { recordActivity } from "../activity/repository.js";
import { findTaskRow } from "../tasks/repository.js";
import * as repo from "./repository.js";
import type { StartUploadBody } from "./schemas.js";

export function requireStore(store: ObjectStore | null | undefined): ObjectStore {
  if (!store) throw new AppError("UNAVAILABLE", "File attachments are turned off.");
  return store;
}

async function taskOrThrow(ctx: Ctx, taskId: string) {
  const task = await findTaskRow(ctx.db, ctx.user.orgId, taskId);
  if (!task) throw notFound("Task");
  return task;
}

export const storageKey = (orgId: string, id: string) => `org/${orgId.toLowerCase()}/att/${id}`;

/** Anyone who can see the task can attach to it (as with comments). */
export async function startUpload(ctx: Ctx, store: ObjectStore, taskId: string, input: StartUploadBody) {
  await taskOrThrow(ctx, taskId);
  const id = newId("att");
  const key = storageKey(ctx.user.orgId, id);
  await repo.insertAttachment(ctx.db, { id, orgId: ctx.user.orgId, taskId, uploadedBy: ctx.user.id, storageKey: key, status: "pending", ...input });
  const upload = await store.presignUpload(key, input);
  return { attachment: (await repo.findAttachmentView(ctx.db, ctx.user.orgId, id))!, upload };
}

/** Checks the uploaded bytes. Safe to call twice: a ready attachment is returned as it is. */
export async function completeUpload(ctx: Ctx, store: ObjectStore, id: string, logger: Logger) {
  const row = await repo.findAttachment(ctx.db, ctx.user.orgId, id);
  if (!row) throw notFound("Attachment");
  if (row.uploadedBy !== ctx.user.id) throw forbidden("Only the person uploading a file can finish the upload.");
  if (row.status === "ready") return (await repo.findAttachmentView(ctx.db, ctx.user.orgId, id))!;
  if (row.status === "rejected") throw conflict("This upload was rejected. Start a new one.");

  const bytes = await store.read(row.storageKey);
  if (!bytes) throw new AppError("PRECONDITION_FAILED", "The file hasn't arrived yet. Upload it, then try again.");
  if (bytes.length !== row.sizeBytes || sha256Hex(bytes) !== row.sha256) {
    await repo.settle(ctx.db, ctx.user.orgId, id, "rejected");
    // The cleanup job removes it too; this just frees the space sooner.
    await store.remove(row.storageKey).catch((err: Error) => logger.warn({ attachmentId: id, err: err.message }, "could not remove rejected upload"));
    throw conflict("The uploaded file doesn't match its size or checksum. Try uploading it again.", { file: "Size or SHA-256 mismatch" });
  }
  const task = await findTaskRow(ctx.db, ctx.user.orgId, row.taskId);
  await ctx.db.transaction(async (tx) => {
    // Only the request that flips pending -> ready records the event, so a double "complete" is one activity entry.
    if (await repo.settle(tx, ctx.user.orgId, id, "ready")) {
      await recordActivity(tx, ctx, { projectId: task?.projectId, taskId: row.taskId, type: "attachment.added", data: { attachmentId: id, fileName: row.fileName, sizeBytes: row.sizeBytes } });
    }
  });
  return (await repo.findAttachmentView(ctx.db, ctx.user.orgId, id))!;
}

export async function listAttachments(ctx: Ctx, taskId: string) {
  await taskOrThrow(ctx, taskId);
  return repo.listReady(ctx.db, ctx.user.orgId, taskId);
}

/** A short-lived link to the file. The link is the only way to the bytes; the bucket is private. */
export async function downloadLink(ctx: Ctx, store: ObjectStore, id: string) {
  const row = await repo.findAttachment(ctx.db, ctx.user.orgId, id);
  if (!row || row.status !== "ready") throw notFound("Attachment");
  // The task's project might be archived since; then the file goes with it.
  await taskOrThrow(ctx, row.taskId);
  return store.presignDownload(row.storageKey, { fileName: row.fileName, contentType: row.contentType });
}

/** The uploader, an owner or a project manager can remove a file. The bytes are purged later by a job. */
export async function deleteAttachment(ctx: Ctx, id: string) {
  const row = await repo.findAttachment(ctx.db, ctx.user.orgId, id);
  if (!row || row.status === "rejected") throw notFound("Attachment");
  if (row.uploadedBy !== ctx.user.id && !can(ctx.user.role, "comment:moderate")) throw forbidden("You can only remove files you attached.");
  const task = await findTaskRow(ctx.db, ctx.user.orgId, row.taskId);
  await ctx.db.transaction(async (tx) => {
    await repo.softDelete(tx, ctx.user.orgId, id);
    if (row.status === "ready") {
      await recordActivity(tx, ctx, { projectId: task?.projectId, taskId: row.taskId, type: "attachment.deleted", data: { attachmentId: id, fileName: row.fileName } });
    }
    if (row.uploadedBy !== ctx.user.id) {
      await auditFor(ctx)(tx, { action: "attachment.moderated", entityType: "attachment", entityId: id, before: { uploadedBy: row.uploadedBy, fileName: row.fileName, sha256: row.sha256 } });
    }
  });
}
