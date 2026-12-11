/**
 * Synthetic demo data: two organizations so tenant isolation can be shown.
 * Running it again resets the demo data to this state.
 *
 * `history: true` (used by `npm run db:seed`, not by the tests) also writes
 * eight weeks of backdated task history, so analytics and briefings have a
 * pace to work with. Tests keep the small fixed data set.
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

export async function seed(db: Db, options: { history?: boolean; now?: Date } = {}): Promise<void> {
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
      { id: "u_auditor", name: "Avery Auditor", email: "auditor@acme.test", passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_gowner", name: "Grace Owner", email: "owner@globex.test", passwordHash: DEMO_PASSWORD_HASH },
      { id: "u_gmember", name: "Gus Member", email: "member@globex.test", passwordHash: DEMO_PASSWORD_HASH },
    ]);
    await tx.insert(s.memberships).values([
      { orgId: "org_acme", userId: "u_owner", role: "org_owner" },
      { orgId: "org_acme", userId: "u_pm", role: "project_manager" },
      { orgId: "org_acme", userId: "u_member", role: "member" },
      { orgId: "org_acme", userId: "u_ravi", role: "member" },
      { orgId: "org_acme", userId: "u_auditor", role: "auditor" },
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
    // Two example workflow rules on the platform project.
    await tx.insert(s.workflowRules).values([
      {
        id: "wfr_review", orgId: "org_acme", projectId: "p_platform", name: "Tell managers when work is ready for review",
        trigger: "task.status_changed", conditions: { status: "review" }, action: { type: "notify", target: "project_managers" }, createdBy: "u_pm",
      },
      {
        id: "wfr_unassigned_high", orgId: "org_acme", projectId: "p_platform", name: "Raise priority of reopened tasks",
        trigger: "task.status_changed", conditions: { status: "todo" }, action: { type: "set_priority", priority: "high" }, createdBy: "u_pm", enabled: false,
      },
    ]);
    if (options.history) await seedHistory(tx, options.now ?? new Date());
  });
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Eight weeks of backdated history for the Acme projects: finished tasks with
 * created → in progress → done events, and start dates for the open tasks.
 * Deterministic for a given `now`. Events are marked dispatched, so the worker
 * doesn't send notifications for things that "happened" weeks ago.
 */
export async function seedHistory(tx: Tx, now: Date) {
  let state = 42;
  const rand = () => ((state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const day = 86_400_000;
  const at = (daysAgo: number, hour = 10) => new Date(Math.floor(now.getTime() / day) * day - daysAgo * day + hour * 3_600_000);
  const people = ["u_member", "u_ravi", "u_pm"];
  const titles = [
    "Set up CI for the web app", "Password reset email", "Project archive flow", "Task filters on the board", "Invite expiry job",
    "Comment mentions", "Milestone progress bar", "Keyboard shortcuts for the board", "Rate limit the login form", "Empty states for projects",
    "Due date reminders", "Export tasks as CSV", "Dark mode tokens", "Team settings page", "Activity timeline paging",
    "Audit log retention policy", "Slow query on task search", "Role badges in the member list", "Bulk move tasks",
  ];

  type Ev = { id: string; orgId: string; projectId: string; taskId: string; actorId: string; type: string; data: Record<string, unknown>; createdAt: Date; dispatchedAt: Date };
  const events: Ev[] = [];
  const ev = (taskId: string, projectId: string, actorId: string, type: string, data: Record<string, unknown>, when: Date) =>
    events.push({ id: `act_seed_${events.length + 1}`, orgId: "org_acme", projectId, taskId, actorId, type, data, createdAt: when, dispatchedAt: when });

  // Finished work on the platform project, numbers 100-118, spread over the last eight weeks.
  const done = titles.map((title, i) => {
    const created = 56 - Math.floor(i * 2.6) - Math.floor(rand() * 3);
    const started = created - 1 - Math.floor(rand() * 3);
    const finished = Math.max(1, started - 2 - Math.floor(rand() * 6));
    const assigneeId = people[i % people.length]!;
    const priority = (["low", "medium", "high"] as const)[Math.floor(rand() * 3)]!;
    return { id: `th${i + 1}`, number: 100 + i, title, assigneeId, priority, created, started, finished };
  });
  await tx.insert(s.tasks).values(
    done.map((d) => ({
      id: d.id, orgId: "org_acme", projectId: "p_platform", number: d.number, title: d.title, status: "done", priority: d.priority,
      assigneeId: d.assigneeId, milestoneId: "ms_beta", createdBy: "u_pm", createdAt: at(d.created), updatedAt: at(d.finished, 16), version: 3,
    })),
  );
  for (const d of done) {
    ev(d.id, "p_platform", "u_pm", "task.created", { title: d.title, number: d.number, status: "todo", priority: d.priority, assigneeId: d.assigneeId, dueDate: null }, at(d.created));
    ev(d.id, "p_platform", d.assigneeId, "task.updated", { from: { status: "todo" }, to: { status: "in_progress" } }, at(d.started, 11));
    ev(d.id, "p_platform", d.assigneeId, "task.updated", { from: { status: "in_progress" }, to: { status: "done" } }, at(d.finished, 16));
  }

  // The open and already-finished seed tasks get a believable start, and the two done ones a finish.
  const open: [id: string, projectId: string, createdDaysAgo: number, path: string[], by: string][] = [
    ["t1", "p_platform", 9, [], "u_member"], ["t2", "p_platform", 6, [], "u_owner"], ["t3", "p_platform", 20, ["in_progress"], "u_member"],
    ["t4", "p_platform", 14, ["in_progress"], "u_pm"], ["t5", "p_platform", 18, ["in_progress", "review"], "u_ravi"],
    ["t6", "p_platform", 30, ["in_progress", "done"], "u_pm"], ["t7", "p_platform", 26, ["in_progress", "done"], "u_member"],
    ["t8", "p_portal", 12, ["in_progress"], "u_member"], ["t9", "p_portal", 8, [], "u_owner"],
  ];
  for (const [id, projectId, created, path, by] of open) {
    const [task] = await tx.select().from(s.tasks).where(sql`${s.tasks.id} = ${id}`);
    await tx.update(s.tasks).set({ createdAt: at(created), updatedAt: at(Math.max(0, created - path.length * 3), 15) }).where(sql`${s.tasks.id} = ${id}`);
    ev(id, projectId, "u_pm", "task.created", { title: task!.title, number: task!.number, status: "todo", priority: task!.priority, assigneeId: task!.assigneeId, dueDate: task!.dueDate }, at(created));
    let from = "todo";
    path.forEach((to, i) => {
      ev(id, projectId, by, "task.updated", { from: { status: from }, to: { status: to } }, at(Math.max(0, created - (i + 1) * 3), 15));
      from = to;
    });
  }
  await tx.insert(s.activityEvents).values(events);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const { db, pool } = createDb(url);
  await seed(db, { history: process.env.SEED_HISTORY !== "false" });
  await pool.end();
  console.log("demo data seeded");
}
