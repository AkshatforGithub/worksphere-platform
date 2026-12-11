import { asc, count, eq, sql } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { memberships, organizations, projects, users } from "../../db/schema.js";

export async function listAllOrganizations(db: Tx) {
  return db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      plan: organizations.plan,
      createdAt: organizations.createdAt,
      members: sql<number>`(select count(*)::int from ${memberships} m where m.org_id = "organizations"."id")`,
      projects: sql<number>`(select count(*)::int from ${projects} p where p.org_id = "organizations"."id" and p.archived_at is null)`,
    })
    .from(organizations)
    .orderBy(asc(organizations.createdAt));
}

export async function findOrganization(db: Tx, orgId: string) {
  const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return org ?? null;
}

export async function updateOrganizationName(db: Tx, orgId: string, name: string) {
  const [org] = await db.update(organizations).set({ name }).where(eq(organizations.id, orgId)).returning();
  return org;
}

export async function listMembers(db: Tx, orgId: string) {
  return db
    .select({ id: users.id, name: users.name, email: users.email, role: memberships.role, joinedAt: memberships.createdAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, orgId))
    .orderBy(asc(users.name));
}

export async function isMember(db: Tx, orgId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(memberships)
    .where(sql`${memberships.orgId} = ${orgId} and ${memberships.userId} = ${userId}`);
  return row.n > 0;
}

/** Members who can hold tasks: everyone except auditors, who are read-only. */
export async function isAssignable(db: Tx, orgId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(memberships)
    .where(sql`${memberships.orgId} = ${orgId} and ${memberships.userId} = ${userId} and ${memberships.role} <> 'auditor'`);
  return row.n > 0;
}
