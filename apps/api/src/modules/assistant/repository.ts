import { and, desc, eq, gt, or } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { assistantActions, assistantAnswers } from "../../db/schema.js";

export async function insertAnswer(db: Tx, values: typeof assistantAnswers.$inferInsert) {
  await db.insert(assistantAnswers).values(values);
}

/** Feedback can only be left by the person who asked. */
export async function saveFeedback(db: Tx, orgId: string, userId: string, id: string, rating: "up" | "down", correction: string | null) {
  const [row] = await db
    .update(assistantAnswers)
    .set({ rating, correction, feedbackAt: new Date() })
    .where(and(eq(assistantAnswers.id, id), eq(assistantAnswers.orgId, orgId), eq(assistantAnswers.userId, userId)))
    .returning({ rating: assistantAnswers.rating, correction: assistantAnswers.correction });
  return row ?? null;
}

export async function insertAction(db: Tx, values: typeof assistantActions.$inferInsert) {
  const [row] = await db.insert(assistantActions).values(values).returning();
  return row;
}

/** Locks a proposal belonging to this user in this organization; anyone else's is "not found". */
export async function lockAction(tx: Tx, orgId: string, userId: string, id: string) {
  const [row] = await tx
    .select()
    .from(assistantActions)
    .where(and(eq(assistantActions.id, id), eq(assistantActions.orgId, orgId), eq(assistantActions.proposedFor, userId)))
    .for("update")
    .limit(1);
  return row ?? null;
}

export async function decideAction(tx: Tx, id: string, status: "confirmed" | "rejected", userId: string, result: Record<string, unknown> | null) {
  const [row] = await tx.update(assistantActions).set({ status, decidedBy: userId, decidedAt: new Date(), result }).where(eq(assistantActions.id, id)).returning();
  return row;
}

export async function markUndone(tx: Tx, id: string) {
  const [row] = await tx.update(assistantActions).set({ status: "undone", undoneAt: new Date() }).where(eq(assistantActions.id, id)).returning();
  return row;
}

/** Proposals still waiting for this person, and their confirmations that can still be undone. */
export async function listOpenActions(db: Tx, orgId: string, userId: string, projectId: string | undefined, undoMinutes: number) {
  const now = new Date();
  return db
    .select()
    .from(assistantActions)
    .where(
      and(
        eq(assistantActions.orgId, orgId),
        eq(assistantActions.proposedFor, userId),
        projectId ? eq(assistantActions.projectId, projectId) : undefined,
        or(
          and(eq(assistantActions.status, "proposed"), gt(assistantActions.expiresAt, now)),
          and(eq(assistantActions.status, "confirmed"), gt(assistantActions.decidedAt, new Date(now.getTime() - undoMinutes * 60_000))),
        ),
      ),
    )
    .orderBy(desc(assistantActions.createdAt))
    .limit(50);
}

export const actionView = (row: typeof assistantActions.$inferSelect) => ({
  id: row.id,
  tool: row.tool,
  status: row.status,
  summary: row.summary,
  result: row.result,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  undoneAt: row.undoneAt?.toISOString() ?? null,
});
