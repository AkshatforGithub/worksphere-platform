import { eq, sql } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { memberships, organizations, users } from "../../db/schema.js";

export async function findUserWithMembership(db: Tx, email: string) {
  const [row] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      isPlatformAdmin: users.isPlatformAdmin,
      orgId: memberships.orgId,
      role: memberships.role,
      orgName: organizations.name,
    })
    .from(users)
    .leftJoin(memberships, eq(memberships.userId, users.id))
    .leftJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(eq(sql`lower(${users.email})`, email))
    .orderBy(memberships.createdAt)
    .limit(1);
  return row ?? null;
}
