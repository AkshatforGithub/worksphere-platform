import { and, asc, count, desc, eq, ilike, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { comments, projects, tasks, users } from "../../db/schema.js";
import { offsetOf } from "../../lib/pagination.js";
import type { ListTasksQuery } from "./schemas.js";

export const taskView = {
  id: tasks.id,
  key: sql<string>`${projects.key} || '-' || ${tasks.number}`,
  number: tasks.number,
  projectId: tasks.projectId,
  projectKey: projects.key,
  projectName: projects.name,
  parentId: tasks.parentId,
  milestoneId: tasks.milestoneId,
  title: tasks.title,
  description: tasks.description,
  status: tasks.status,
  priority: tasks.priority,
  assigneeId: tasks.assigneeId,
  assigneeName: users.name,
  dueDate: tasks.dueDate,
  version: tasks.version,
  createdBy: tasks.createdBy,
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
  commentCount: sql<number>`(select count(*)::int from ${comments} c where c.task_id = "tasks"."id" and c.deleted_at is null)`,
};

const SORTS: Record<ListTasksQuery["sort"], SQL[]> = {
  due: [sql`${tasks.dueDate} asc nulls last`, asc(tasks.number)],
  "-due": [sql`${tasks.dueDate} desc nulls last`, asc(tasks.number)],
  created: [asc(tasks.createdAt)],
  "-created": [desc(tasks.createdAt)],
  number: [asc(tasks.number)],
  "-number": [desc(tasks.number)],
  priority: [sql`case ${tasks.priority} when 'high' then 0 when 'medium' then 1 else 2 end`, asc(tasks.number)],
};

export async function listTasks(db: Tx, orgId: string, userId: string, projectId: string | null, q: ListTasksQuery, today: string) {
  const where: SQL[] = [eq(tasks.orgId, orgId), isNull(projects.archivedAt)];
  if (projectId) where.push(eq(tasks.projectId, projectId));
  if (q.status?.length) where.push(inArray(tasks.status, q.status));
  if (q.priority?.length) where.push(inArray(tasks.priority, q.priority));
  if (q.assignee === "me") where.push(eq(tasks.assigneeId, userId));
  else if (q.assignee === "none") where.push(isNull(tasks.assigneeId));
  else if (q.assignee) where.push(eq(tasks.assigneeId, q.assignee));
  if (q.overdue === "true") where.push(ne(tasks.status, "done"), lt(tasks.dueDate, today));
  if (q.q) where.push(ilike(tasks.title, `%${q.q}%`));
  if (q.parentId) where.push(eq(tasks.parentId, q.parentId));
  if (q.topLevel === "true") where.push(isNull(tasks.parentId));

  const base = db.select(taskView).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).leftJoin(users, eq(users.id, tasks.assigneeId));
  const [rows, [{ total }]] = await Promise.all([
    base.where(and(...where)).orderBy(...SORTS[q.sort]).limit(q.pageSize).offset(offsetOf(q)),
    db.select({ total: count() }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(and(...where)),
  ]);
  return { rows, total };
}

export async function findTask(db: Tx, orgId: string, id: string) {
  const [row] = await db
    .select(taskView)
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(and(eq(tasks.id, id), eq(tasks.orgId, orgId), isNull(projects.archivedAt)))
    .limit(1);
  return row ?? null;
}

export async function insertTask(db: Tx, values: typeof tasks.$inferInsert) {
  await db.insert(tasks).values(values);
}

/** Applies the change only if the stored version still matches; returns false otherwise. */
export async function updateTaskIfVersion(db: Tx, orgId: string, id: string, version: number, values: Partial<typeof tasks.$inferInsert>) {
  const rows = await db
    .update(tasks)
    .set({ ...values, version: sql`${tasks.version} + 1`, updatedAt: new Date() })
    .where(and(eq(tasks.id, id), eq(tasks.orgId, orgId), eq(tasks.version, version)))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

export async function deleteTask(db: Tx, orgId: string, id: string) {
  const rows = await db.delete(tasks).where(and(eq(tasks.id, id), eq(tasks.orgId, orgId))).returning({ id: tasks.id });
  return rows.length > 0;
}

export async function findTaskRow(db: Tx, orgId: string, id: string) {
  const [row] = await db.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.orgId, orgId))).limit(1);
  return row ?? null;
}
