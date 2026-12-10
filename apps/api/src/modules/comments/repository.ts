import { and, asc, eq, isNull } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { comments, users } from "../../db/schema.js";

const view = {
  id: comments.id,
  taskId: comments.taskId,
  authorId: comments.authorId,
  authorName: users.name,
  body: comments.body,
  createdAt: comments.createdAt,
  updatedAt: comments.updatedAt,
};

export const listComments = (db: Tx, orgId: string, taskId: string) =>
  db
    .select(view)
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .where(and(eq(comments.orgId, orgId), eq(comments.taskId, taskId), isNull(comments.deletedAt)))
    .orderBy(asc(comments.createdAt), asc(comments.id));

export async function findComment(db: Tx, orgId: string, id: string) {
  const [row] = await db.select().from(comments).where(and(eq(comments.id, id), eq(comments.orgId, orgId), isNull(comments.deletedAt))).limit(1);
  return row ?? null;
}

export async function findCommentView(db: Tx, orgId: string, id: string) {
  const [row] = await db.select(view).from(comments).innerJoin(users, eq(users.id, comments.authorId)).where(and(eq(comments.id, id), eq(comments.orgId, orgId))).limit(1);
  return row ?? null;
}

export async function insertComment(db: Tx, values: typeof comments.$inferInsert) {
  await db.insert(comments).values(values);
}

export async function updateComment(db: Tx, orgId: string, id: string, values: Partial<typeof comments.$inferInsert>) {
  await db.update(comments).set(values).where(and(eq(comments.id, id), eq(comments.orgId, orgId)));
}
