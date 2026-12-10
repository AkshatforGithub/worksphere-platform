import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "../../db/client.js";
import { teamMembers, teams, users } from "../../db/schema.js";

export const listTeams = (db: Tx, orgId: string) =>
  db
    .select({
      id: teams.id,
      name: teams.name,
      createdAt: teams.createdAt,
      memberCount: sql<number>`(select count(*)::int from ${teamMembers} tm where tm.team_id = "teams"."id")`,
    })
    .from(teams)
    .where(eq(teams.orgId, orgId))
    .orderBy(asc(teams.name));

export async function findTeam(db: Tx, orgId: string, id: string) {
  const [team] = await db.select().from(teams).where(and(eq(teams.id, id), eq(teams.orgId, orgId))).limit(1);
  return team ?? null;
}

export const listTeamMembers = (db: Tx, teamId: string) =>
  db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(eq(teamMembers.teamId, teamId))
    .orderBy(asc(users.name));

export async function insertTeam(db: Tx, values: typeof teams.$inferInsert) {
  const [row] = await db.insert(teams).values(values).returning();
  return row;
}

export async function renameTeam(db: Tx, orgId: string, id: string, name: string) {
  const [row] = await db.update(teams).set({ name }).where(and(eq(teams.id, id), eq(teams.orgId, orgId))).returning();
  return row ?? null;
}

export async function deleteTeam(db: Tx, orgId: string, id: string) {
  const rows = await db.delete(teams).where(and(eq(teams.id, id), eq(teams.orgId, orgId))).returning({ id: teams.id });
  return rows.length > 0;
}

export async function addTeamMember(db: Tx, orgId: string, teamId: string, userId: string) {
  await db.insert(teamMembers).values({ orgId, teamId, userId }).onConflictDoNothing();
}

export async function removeTeamMember(db: Tx, orgId: string, teamId: string, userId: string) {
  const rows = await db
    .delete(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId), eq(teamMembers.orgId, orgId)))
    .returning({ userId: teamMembers.userId });
  return rows.length > 0;
}
