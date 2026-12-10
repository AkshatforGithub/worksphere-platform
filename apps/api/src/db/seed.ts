/**
 * Synthetic demo data: two organizations so tenant isolation can be shown.
 * Running it again resets the demo data to this state.
 */
import { sql } from "drizzle-orm";
import { createDb, type Db } from "./client.js";
import * as s from "./schema.js";

/**
 * MOCK: every synthetic demo account shares one password, shown on the sign-in
 * page in demo mode. The hash is precomputed so seeding stays fast.
 */
export const DEMO_PASSWORD = "worksphere-demo-2026";
const DEMO_PASSWORD_HASH = "scrypt$32768$8$1$Rz36TiMRI_uDcmkCSfUhGA$j0qry2pbGKsW5OUGfMrQa_5JTrR7Br9Jrs3m3wu6p-w";

export async function seed(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`truncate organizations, users restart identity cascade`);

    await tx.insert(s.organizations).values([
      { id: "org_acme", name: "Acme Robotics", slug: "acme", plan: "team", createdAt: new Date("2026-09-01") },
      { id: "org_globex", name: "Globex Logistics", slug: "globex", plan: "business", createdAt: new Date("2026-10-12") },
    ]);
    await tx.insert(s.users).values([
      { id: "u_admin", name: "Priya Admin", email: "admin@worksphere.test", isPlatformAdmin: true, passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_owner", name: "Omar Owner", email: "owner@acme.test", passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_pm", name: "Maya Manager", email: "pm@acme.test", passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_member", name: "Jay Member", email: "member@acme.test", passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_ravi", name: "Ravi Verma", email: "ravi@acme.test", passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_gowner", name: "Grace Owner", email: "owner@globex.test", passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_gmember", name: "Gus Member", email: "member@globex.test", passwordHash: DEMO_PASSWORD_HASH },
    ]);
    await tx.insert(s.memberships).values([
      { orgId: "org_acme", userId: "u_owner", role: "org_owner" },
      { orgId: "org_acme", userId: "u_pm", role: "project_manager" },
      { orgId: "org_acme", userId: "u_member", role: "member" },
      { orgId: "org_acme", userId: "u_ravi", role: "member" },
      { orgId: "org_globex", userId: "u_gowner", role: "org_owner" },
      { orgId: "org_globex", userId: "u_gmember", role: "member" },
    ]);
    await tx.insert(s.teams).values([
      { id: "team_core", orgId: "org_acme", name: "Core platform" },
      { id: "team_ops", orgId: "org_globex", name: "Operations" },
    ]);
    await tx.insert(s.teamMembers).values([
      { teamId: "team_core", userId: "u_pm", orgId: "org_acme" },
      { teamId: "team_core", userId: "u_member", orgId: "org_acme" },
      { teamId: "team_ops", userId: "u_gmember", orgId: "org_globex" },
    ]);
    await tx.insert(s.projects).values([
      { id: "p_platform", orgId: "org_acme", key: "WS", name: "Platform v2", description: "Rebuild core workflows for the beta launch.", status: "active", dueDate: "2027-01-15", nextTaskNumber: 146, createdBy: "u_pm", createdAt: new Date("2026-10-01") },
      { id: "p_portal", orgId: "org_acme", key: "CP", name: "Customer portal", description: "Self-service portal for enterprise customers.", status: "active", dueDate: "2027-02-28", nextTaskNumber: 14, createdBy: "u_owner", createdAt: new Date("2026-10-20") },
      { id: "p_migration", orgId: "org_acme", key: "DM", name: "Data migration", description: "Move legacy task data into WorkSphere.", status: "on_hold", dueDate: null, nextTaskNumber: 1, createdBy: "u_pm", createdAt: new Date("2026-11-02") },
      { id: "p_fleet", orgId: "org_globex", key: "FL", name: "Fleet tracking", description: "Globex internal project — must never be visible to Acme.", status: "active", dueDate: "2027-03-01", nextTaskNumber: 8, createdBy: "u_gowner", createdAt: new Date("2026-11-05") },
    ]);
    await tx.insert(s.milestones).values([
      { id: "ms_beta", orgId: "org_acme", projectId: "p_platform", name: "Beta launch", dueDate: "2027-01-15" },
      { id: "ms_design", orgId: "org_acme", projectId: "p_portal", name: "Design sign-off", dueDate: "2027-01-10" },
      { id: "ms_pilot", orgId: "org_globex", projectId: "p_fleet", name: "Pilot", dueDate: "2027-02-01" },
    ]);
    // A few descriptions so the assistant's search has real text to find.
    const descriptions: Record<string, string> = {
      t1: "Checklist for new customers in their first week: create the organization, invite the team, import tasks and set up one workflow rule.",
      t3: "When a task gets the label needs-review, assign the reviewer configured for that label. Depends on the label service, which is not live yet, so the beta uses a stub.",
      t4: "Chart of open versus completed tasks per day for the current milestone, shown on the project page.",
      t5: "Owners can download the audit log for a date range as CSV. Large exports must stream instead of loading everything into memory.",
      t9: "Collect SAML and OIDC requirements from the three enterprise pilot customers before design sign-off.",
      t10: "Ingest GPS pings from Globex trucks every 30 seconds. Confidential to Globex.",
    };
    const t = (
      id: string, projectId: string, number: number, title: string, status: string, priority: string,
      assigneeId: string | null, dueDate: string | null, milestoneId: string | null, orgId = "org_acme",
    ) => ({ id, orgId, projectId, number, title, description: descriptions[id] ?? "", status, priority, assigneeId, dueDate, milestoneId, createdBy: "u_pm" });
    await tx.insert(s.tasks).values([
      t("t1", "p_platform", 142, "Draft Q1 onboarding checklist", "todo", "low", "u_member", "2026-12-18", "ms_beta"),
      t("t2", "p_platform", 145, "Invite design contractors to Acme org", "todo", "medium", "u_owner", "2026-12-20", "ms_beta"),
      t("t3", "p_platform", 131, "Workflow rule: auto-assign reviewer on label", "in_progress", "high", "u_member", "2026-12-09", "ms_beta"),
      t("t4", "p_platform", 138, "Milestone burndown widget", "in_progress", "medium", "u_pm", "2026-12-14", "ms_beta"),
      t("t5", "p_platform", 127, "Audit log export to CSV", "review", "medium", "u_ravi", "2026-12-12", "ms_beta"),
      t("t6", "p_platform", 119, "Org-level role permissions matrix", "done", "high", "u_pm", "2026-12-02", "ms_beta"),
      t("t7", "p_platform", 121, "Email digest for overdue tasks", "done", "low", "u_member", "2026-12-04", "ms_beta"),
      t("t8", "p_portal", 12, "Wireframe account settings", "in_progress", "medium", "u_member", "2026-12-22", "ms_design"),
      t("t9", "p_portal", 13, "SSO requirements doc", "todo", "high", "u_owner", "2027-01-05", "ms_design"),
      { ...t("t10", "p_fleet", 7, "Globex-only: GPS ingest", "todo", "high", "u_gmember", "2026-12-30", "ms_pilot", "org_globex"), createdBy: "u_gowner" },
    ]);
    await tx.insert(s.comments).values([
      { id: "c1", orgId: "org_acme", taskId: "t3", authorId: "u_pm", body: "Blocked until the label service ships. Can we stub it for the beta?" },
      { id: "c2", orgId: "org_acme", taskId: "t3", authorId: "u_member", body: "Stubbing it today, PR by Friday." },
    ]);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const { db, pool } = createDb(url);
  await seed(db);
  await pool.end();
  console.log("demo data seeded");
}
