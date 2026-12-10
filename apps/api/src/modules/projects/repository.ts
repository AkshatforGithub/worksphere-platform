import { and, count, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { milestones, projects, tasks } from "../../db/schema.js";
import { offsetOf, type PageQuery } from "../../lib/pagination.js";

/** Project columns plus task counts and the current (earliest open) milestone's progress. */
const projectSummary = {
  id: projects.id,
  key: projects.key,
  name: projects.name,
  description: projects.description,
  status: projects.status,
  dueDate: projects.dueDate,
  createdBy: projects.createdBy,
  createdAt: projects.createdAt,
  updatedAt: projects.updatedAt,
  archivedAt: projects.archivedAt,
  totalTasks: sql<number>`(select count(*)::int from ${tasks} t where t.project_id = "projects"."id")`,
  openTasks: sql<number>`(select count(*)::int from ${tasks} t where t.project_id = "projects"."id" and t.status <> 'done')`,
  milestone: sql<{ id: string; name: string; dueDate: string | null; progress: number } | null>`(
    select json_build_object(
      'id', m.id, 'name', m.name, 'dueDate', m.due_date,
      'progress', coalesce((select round(100.0 * count(*) filter (where t.status = 'done') / nullif(count(*), 0))::int
                            from ${tasks} t where t.milestone_id = m.id), 0))
    from ${milestones} m where m.project_id = "projects"."id" and m.status = 'open'
    order by m.due_date nulls last, m.created_at limit 1)`,
};

export async function listProjects(
  db: Tx,
  orgId: string,
  filter: { status?: string; q?: string; includeArchived?: boolean },
  page: PageQuery,
) {
  const where: SQL[] = [eq(projects.orgId, orgId)];
  if (!filter.includeArchived) where.push(isNull(projects.archivedAt));
  if (filter.status) where.push(eq(projects.status, filter.status));
  if (filter.q) where.push(or(ilike(projects.name, `%${filter.q}%`), ilike(projects.key, `%${filter.q}%`))!);
  const [rows, [{ total }]] = await Promise.all([
    db.select(projectSummary).from(projects).where(and(...where)).orderBy(desc(projects.createdAt)).limit(page.pageSize).offset(offsetOf(page)),
    db.select({ total: count() }).from(projects).where(and(...where)),
  ]);
  return { rows, total };
}

export async function findProject(db: Tx, orgId: string, id: string) {
  // Archived projects behave as deleted for everyday reads.
  const [row] = await db
    .select(projectSummary)
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.orgId, orgId), isNull(projects.archivedAt)))
    .limit(1);
  return row ?? null;
}

export async function insertProject(db: Tx, values: typeof projects.$inferInsert) {
  await db.insert(projects).values(values);
}

export async function updateProject(db: Tx, orgId: string, id: string, values: Partial<typeof projects.$inferInsert>) {
  const rows = await db
    .update(projects)
    .set({ ...values, updatedAt: new Date() })
    .where(and(eq(projects.id, id), eq(projects.orgId, orgId), isNull(projects.archivedAt)))
    .returning({ id: projects.id });
  return rows.length > 0;
}

/** Hands out the next task number for a project; the row lock makes it safe under concurrency. */
export async function takeTaskNumber(db: Tx, orgId: string, projectId: string): Promise<number | null> {
  const [row] = await db
    .update(projects)
    .set({ nextTaskNumber: sql`${projects.nextTaskNumber} + 1` })
    .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId), isNull(projects.archivedAt)))
    .returning({ number: sql<number>`${projects.nextTaskNumber} - 1` });
  return row?.number ?? null;
}
