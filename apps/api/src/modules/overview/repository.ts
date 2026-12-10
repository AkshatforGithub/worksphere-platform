import { and, count, eq, isNull, lt, ne } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { invitations, memberships, projects, tasks } from "../../db/schema.js";

export async function countsFor(db: Tx, orgId: string, userId: string, today: string) {
  const open = and(eq(tasks.orgId, orgId), ne(tasks.status, "done"), isNull(projects.archivedAt));
  const n = async (q: Promise<{ n: number }[]>) => (await q)[0].n;
  const [projectCount, openTasks, overdue, myOpenTasks, members, pendingInvites] = await Promise.all([
    n(db.select({ n: count() }).from(projects).where(and(eq(projects.orgId, orgId), isNull(projects.archivedAt)))),
    n(db.select({ n: count() }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(open)),
    n(db.select({ n: count() }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(and(open, lt(tasks.dueDate, today)))),
    n(db.select({ n: count() }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(and(open, eq(tasks.assigneeId, userId)))),
    n(db.select({ n: count() }).from(memberships).where(eq(memberships.orgId, orgId))),
    n(db.select({ n: count() }).from(invitations).where(and(eq(invitations.orgId, orgId), eq(invitations.status, "pending")))),
  ]);
  return { projects: projectCount, openTasks, overdue, myOpenTasks, members, pendingInvites };
}
