import { and, eq } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { assistantAnswers } from "../../db/schema.js";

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
