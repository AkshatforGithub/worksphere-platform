import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { assistantActions, assistantAnswers, memberships, users } from "../../db/schema.js";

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

export const actionView = (row: typeof assistantActions.$inferSelect) => ({
  id: row.id,
  tool: row.tool,
  status: row.status,
  summary: row.summary,
  result: row.result,
  decidedAt: row.decidedAt?.toISOString() ?? null,
});

/** Exact (case-insensitive) name match among this organization's members only. */
export async function findMemberIdByName(db: Tx, orgId: string, name: string) {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.orgId, orgId)))
    .where(sql`lower(${users.name}) = lower(${name})`)
    .limit(2);
  // Ambiguous names are treated as unknown rather than guessed.
  return rows.length === 1 ? rows[0].id : null;
}
