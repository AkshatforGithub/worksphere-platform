import { and, count, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { auditEvents, users } from "../../db/schema.js";
import { offsetOf } from "../../lib/pagination.js";
import type { ListAuditQuery } from "./schemas.js";

export async function listAuditEvents(db: Db, orgId: string, q: ListAuditQuery) {
  const where: SQL[] = [eq(auditEvents.orgId, orgId)];
  if (q.action) where.push(eq(auditEvents.action, q.action));
  if (q.entityType) where.push(eq(auditEvents.entityType, q.entityType));
  if (q.actorId) where.push(eq(auditEvents.actorId, q.actorId));
  if (q.from) where.push(gte(auditEvents.createdAt, sql`${q.from}::date`));
  // `to` is inclusive: everything before the start of the next day.
  if (q.to) where.push(lt(auditEvents.createdAt, sql`${q.to}::date + 1`));
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: auditEvents.id,
        action: auditEvents.action,
        entityType: auditEvents.entityType,
        entityId: auditEvents.entityId,
        actorId: auditEvents.actorId,
        actorName: users.name,
        before: auditEvents.before,
        after: auditEvents.after,
        requestId: auditEvents.requestId,
        createdAt: auditEvents.createdAt,
      })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorId))
      .where(and(...where))
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(q.pageSize)
      .offset(offsetOf(q)),
    db.select({ total: count() }).from(auditEvents).where(and(...where)),
  ]);
  return { rows, total };
}
