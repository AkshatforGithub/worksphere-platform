import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { milestones, tasks } from "../../db/schema.js";

const withProgress = {
  id: milestones.id,
  projectId: milestones.projectId,
  name: milestones.name,
  dueDate: milestones.dueDate,
  status: milestones.status,
  createdAt: milestones.createdAt,
  totalTasks: sql<number>`(select count(*)::int from ${tasks} t where t.milestone_id = "milestones"."id")`,
  doneTasks: sql<number>`(select count(*)::int from ${tasks} t where t.milestone_id = "milestones"."id" and t.status = 'done')`,
};

export const listMilestones = (db: Tx, orgId: string, projectId: string) =>
  db
    .select(withProgress)
    .from(milestones)
    .where(and(eq(milestones.orgId, orgId), eq(milestones.projectId, projectId)))
    .orderBy(sql`${milestones.dueDate} nulls last`, asc(milestones.createdAt));

export async function findMilestone(db: Tx, orgId: string, id: string) {
  const [row] = await db.select(withProgress).from(milestones).where(and(eq(milestones.id, id), eq(milestones.orgId, orgId))).limit(1);
  return row ?? null;
}

export async function insertMilestone(db: Tx, values: typeof milestones.$inferInsert) {
  await db.insert(milestones).values(values);
}

export async function updateMilestone(db: Tx, orgId: string, id: string, values: Partial<typeof milestones.$inferInsert>) {
  const rows = await db.update(milestones).set(values).where(and(eq(milestones.id, id), eq(milestones.orgId, orgId))).returning({ projectId: milestones.projectId });
  return rows[0] ?? null;
}

export async function deleteMilestone(db: Tx, orgId: string, id: string) {
  const rows = await db.delete(milestones).where(and(eq(milestones.id, id), eq(milestones.orgId, orgId))).returning({ projectId: milestones.projectId });
  return rows[0] ?? null;
}
