/**
 * MOCK DATA STORE — Assessment 01 only.
 *
 * An in-memory stand-in for the Express API + PostgreSQL that arrive in
 * Assessments 02 and 03. Everything goes through `src/server/data/*`, which
 * applies the same session, role and tenant checks the real API will; swapping
 * this file for API calls doesn't change any page or component.
 *
 * Data is synthetic. It resets when the server restarts.
 */
import "server-only";
import type { Role, WorkspaceRole } from "@/lib/auth/roles";

export type Organization = { id: string; name: string; slug: string; plan: "free" | "team" | "business"; createdAt: string };
export type User = { id: string; name: string; email: string; role: Role; orgId: string | null };
export type ProjectStatus = "active" | "on_hold" | "completed";
export type Project = {
  id: string;
  orgId: string;
  key: string;
  name: string;
  description: string;
  status: ProjectStatus;
  dueDate: string | null;
  milestone: { name: string; progress: number } | null;
  createdBy: string;
  createdAt: string;
};
export type TaskStatus = "todo" | "in_progress" | "review" | "done";
export type TaskPriority = "low" | "medium" | "high";
export type Task = {
  id: string;
  orgId: string;
  projectId: string;
  number: number;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId: string | null;
  dueDate: string | null;
};
export type Invitation = {
  id: string;
  orgId: string;
  email: string;
  role: Exclude<WorkspaceRole, "org_owner">;
  invitedBy: string;
  createdAt: string;
};

/**
 * Metadata about each assistant answer: enough to trace it and attach feedback.
 * The question and answer text are not stored; a user's correction is.
 */
export type AssistantAnswer = {
  id: string;
  orgId: string;
  projectId: string;
  userId: string;
  provider: string;
  model: string;
  promptVersion: string;
  status: "completed" | "failed" | "cancelled";
  latencyMs: number;
  createdAt: string;
  feedback: { rating: "up" | "down"; correction: string | null; at: string } | null;
};

type Store = {
  organizations: Organization[];
  users: User[];
  projects: Project[];
  tasks: Task[];
  invitations: Invitation[];
  assistantAnswers: AssistantAnswer[];
};

function seed(): Store {
  const organizations: Organization[] = [
    { id: "org_acme", name: "Acme Robotics", slug: "acme", plan: "team", createdAt: "2026-09-01" },
    { id: "org_globex", name: "Globex Logistics", slug: "globex", plan: "business", createdAt: "2026-10-12" },
  ];
  const users: User[] = [
    { id: "u_admin", name: "Priya Admin", email: "admin@worksphere.test", role: "platform_admin", orgId: null },
    { id: "u_owner", name: "Omar Owner", email: "owner@acme.test", role: "org_owner", orgId: "org_acme" },
    { id: "u_pm", name: "Maya Manager", email: "pm@acme.test", role: "project_manager", orgId: "org_acme" },
    { id: "u_member", name: "Jay Member", email: "member@acme.test", role: "member", orgId: "org_acme" },
    { id: "u_ravi", name: "Ravi Verma", email: "ravi@acme.test", role: "member", orgId: "org_acme" },
    { id: "u_gowner", name: "Grace Owner", email: "owner@globex.test", role: "org_owner", orgId: "org_globex" },
    { id: "u_gmember", name: "Gus Member", email: "member@globex.test", role: "member", orgId: "org_globex" },
  ];
  const projects: Project[] = [
    {
      id: "p_platform", orgId: "org_acme", key: "WS", name: "Platform v2",
      description: "Rebuild core workflows for the beta launch.", status: "active", dueDate: "2027-01-15",
      milestone: { name: "Beta launch", progress: 62 }, createdBy: "u_pm", createdAt: "2026-10-01",
    },
    {
      id: "p_portal", orgId: "org_acme", key: "CP", name: "Customer portal",
      description: "Self-service portal for enterprise customers.", status: "active", dueDate: "2027-02-28",
      milestone: { name: "Design sign-off", progress: 30 }, createdBy: "u_owner", createdAt: "2026-10-20",
    },
    {
      id: "p_migration", orgId: "org_acme", key: "DM", name: "Data migration",
      description: "Move legacy task data into WorkSphere.", status: "on_hold", dueDate: null,
      milestone: null, createdBy: "u_pm", createdAt: "2026-11-02",
    },
    {
      id: "p_fleet", orgId: "org_globex", key: "FL", name: "Fleet tracking",
      description: "Globex internal project — must never be visible to Acme.", status: "active", dueDate: "2027-03-01",
      milestone: { name: "Pilot", progress: 45 }, createdBy: "u_gowner", createdAt: "2026-11-05",
    },
  ];
  const t = (
    id: string, projectId: string, number: number, title: string, status: TaskStatus,
    priority: TaskPriority, assigneeId: string | null, dueDate: string | null, orgId = "org_acme",
  ): Task => ({ id, orgId, projectId, number, title, status, priority, assigneeId, dueDate });
  const tasks: Task[] = [
    t("t1", "p_platform", 142, "Draft Q1 onboarding checklist", "todo", "low", "u_member", "2026-12-18"),
    t("t2", "p_platform", 145, "Invite design contractors to Acme org", "todo", "medium", "u_owner", "2026-12-20"),
    t("t3", "p_platform", 131, "Workflow rule: auto-assign reviewer on label", "in_progress", "high", "u_member", "2026-12-09"),
    t("t4", "p_platform", 138, "Milestone burndown widget", "in_progress", "medium", "u_pm", "2026-12-14"),
    t("t5", "p_platform", 127, "Audit log export to CSV", "review", "medium", "u_ravi", "2026-12-12"),
    t("t6", "p_platform", 119, "Org-level role permissions matrix", "done", "high", "u_pm", "2026-12-02"),
    t("t7", "p_platform", 121, "Email digest for overdue tasks", "done", "low", "u_member", "2026-12-04"),
    t("t8", "p_portal", 12, "Wireframe account settings", "in_progress", "medium", "u_member", "2026-12-22"),
    t("t9", "p_portal", 13, "SSO requirements doc", "todo", "high", "u_owner", "2027-01-05"),
    t("t10", "p_fleet", 7, "Globex-only: GPS ingest", "todo", "high", "u_gmember", "2026-12-30", "org_globex"),
  ];
  return { organizations, users, projects, tasks, invitations: [], assistantAnswers: [] };
}

// Keep one store across hot reloads in development.
const globalForDb = globalThis as unknown as { __worksphereMockDb?: Store };
export const db: Store = globalForDb.__worksphereMockDb ?? seed();
globalForDb.__worksphereMockDb = db;

/** Test helper: restore the seed data. */
export function resetMockDb(): void {
  Object.assign(db, seed());
}

/** Simulated network latency so loading states are visible in development. */
export async function simulateLatency(ms = 150): Promise<void> {
  if (process.env.NODE_ENV === "test" || process.env.MOCK_LATENCY_MS === "0") return;
  await new Promise((r) => setTimeout(r, Number(process.env.MOCK_LATENCY_MS ?? ms)));
}

let counter = 0;
export function newId(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter}`;
}
