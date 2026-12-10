import { and, desc, eq, sql } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { invitations, memberships, users } from "../../db/schema.js";

export const listPending = (db: Tx, orgId: string) =>
  db
    .select()
    .from(invitations)
    .where(and(eq(invitations.orgId, orgId), eq(invitations.status, "pending")))
    .orderBy(desc(invitations.createdAt));

export async function isAlreadyMember(db: Tx, orgId: string, email: string) {
  const [row] = await db
    .select({ id: users.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(sql`lower(${users.email})`, email)))
    .limit(1);
  return Boolean(row);
}

export async function insertInvitation(db: Tx, values: typeof invitations.$inferInsert) {
  const [row] = await db.insert(invitations).values(values).returning();
  return row;
}

export async function revokeInvitation(db: Tx, orgId: string, id: string) {
  const [row] = await db
    .update(invitations)
    .set({ status: "revoked" })
    .where(and(eq(invitations.id, id), eq(invitations.orgId, orgId), eq(invitations.status, "pending")))
    .returning();
  return row ?? null;
}
