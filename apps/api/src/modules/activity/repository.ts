import { and, count, desc, eq, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { activityEvents, users } from "../../db/schema.js";
import { newId } from "../../lib/ids.js";
import { offsetOf, type PageQuery } from "../../lib/pagination.js";
import type { Ctx } from "../../types.js";

export type ActivityInput = { projectId?: string | null; taskId?: string | null; type: string; data?: Record<string, unknown> };

/** Written inside the same transaction as the change it describes. */
export async function recordActivity(tx: Tx, ctx: Ctx, event: ActivityInput): Promise<void> {
  await tx.insert(activityEvents).values({
    id: newId("act"),
    orgId: ctx.user.orgId,
    projectId: event.projectId ?? null,
    taskId: event.taskId ?? null,
    actorId: ctx.user.id,
    type: event.type,
    data: event.data ?? {},
    requestId: ctx.requestId,
  });
}

export async function listActivity(db: Tx, orgId: string, filter: { projectId?: string; taskId?: string }, page: PageQuery) {
  const where: SQL[] = [eq(activityEvents.orgId, orgId)];
  if (filter.projectId) where.push(eq(activityEvents.projectId, filter.projectId));
  if (filter.taskId) where.push(eq(activityEvents.taskId, filter.taskId));
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: activityEvents.id,
        type: activityEvents.type,
        projectId: activityEvents.projectId,
        taskId: activityEvents.taskId,
        data: activityEvents.data,
        actorId: activityEvents.actorId,
        actorName: users.name,
        createdAt: activityEvents.createdAt,
      })
      .from(activityEvents)
      .innerJoin(users, eq(users.id, activityEvents.actorId))
      .where(and(...where))
      .orderBy(desc(activityEvents.createdAt), desc(activityEvents.id))
      .limit(page.pageSize)
      .offset(offsetOf(page)),
    db.select({ total: count() }).from(activityEvents).where(and(...where)),
  ]);
  return { rows, total };
}
