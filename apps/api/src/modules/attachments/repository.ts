import { and, asc, eq, isNull } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { attachments, users } from "../../db/schema.js";

export const attachmentView = {
  id: attachments.id,
  taskId: attachments.taskId,
  fileName: attachments.fileName,
  contentType: attachments.contentType,
  sizeBytes: attachments.sizeBytes,
  sha256: attachments.sha256,
  status: attachments.status,
  uploadedBy: attachments.uploadedBy,
  uploadedByName: users.name,
  createdAt: attachments.createdAt,
};

export async function insertAttachment(db: Tx, values: typeof attachments.$inferInsert) {
  await db.insert(attachments).values(values);
}

export async function findAttachment(db: Tx, orgId: string, id: string) {
  const [row] = await db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.orgId, orgId), isNull(attachments.deletedAt))).limit(1);
  return row ?? null;
}

export async function findAttachmentView(db: Tx, orgId: string, id: string) {
  const [row] = await db
    .select(attachmentView)
    .from(attachments)
    .innerJoin(users, eq(users.id, attachments.uploadedBy))
    .where(and(eq(attachments.id, id), eq(attachments.orgId, orgId)))
    .limit(1);
  return row ?? null;
}

/** Only checked files; pending uploads and rejected ones stay hidden. */
export const listReady = (db: Tx, orgId: string, taskId: string) =>
  db
    .select(attachmentView)
    .from(attachments)
    .innerJoin(users, eq(users.id, attachments.uploadedBy))
    .where(and(eq(attachments.orgId, orgId), eq(attachments.taskId, taskId), eq(attachments.status, "ready"), isNull(attachments.deletedAt)))
    .orderBy(asc(attachments.createdAt), asc(attachments.id));

/** pending -> ready or rejected. Returns false when another request got there first. */
export async function settle(db: Tx, orgId: string, id: string, status: "ready" | "rejected") {
  const rows = await db
    .update(attachments)
    .set({ status, readyAt: status === "ready" ? new Date() : null })
    .where(and(eq(attachments.id, id), eq(attachments.orgId, orgId), eq(attachments.status, "pending")))
    .returning({ id: attachments.id });
  return rows.length === 1;
}

export async function softDelete(db: Tx, orgId: string, id: string) {
  await db.update(attachments).set({ deletedAt: new Date() }).where(and(eq(attachments.id, id), eq(attachments.orgId, orgId)));
}
