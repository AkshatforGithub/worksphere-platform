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

/** Demo accounts for the sign-in page (synthetic users only; demo mode only). */
export const listDemoAccounts = (db: Tx) =>
  db
    .select({ email: users.email, name: users.name, isPlatformAdmin: users.isPlatformAdmin, role: memberships.role })
    .from(users)
    .leftJoin(memberships, eq(memberships.userId, users.id))
    .orderBy(sql`${users.isPlatformAdmin} desc`, organizations.createdAt, sql`case ${memberships.role} when 'org_owner' then 0 when 'project_manager' then 1 else 2 end`, users.name)
    .leftJoin(organizations, eq(organizations.id, memberships.orgId));
