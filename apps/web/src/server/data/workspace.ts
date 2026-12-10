/**
 * Data loaders for workspace pages. Each loader resolves the signed-in user
 * itself and scopes every query to that user's organization, so a caller can
 * never ask for another tenant's data by passing a different id.
 */
import "server-only";
import { notFound } from "next/navigation";
import { requireOrgUser, requireRole } from "@/server/auth/session";
import { db, simulateLatency, type Project, type Task } from "@/server/mock/db";

export type TaskView = Task & { key: string; assigneeName: string | null; projectName: string };
export type ProjectSummary = Project & { openTasks: number; totalTasks: number };

function toTaskView(task: Task): TaskView {
  const project = db.projects.find((p) => p.id === task.projectId);
  const assignee = task.assigneeId ? db.users.find((u) => u.id === task.assigneeId) : null;
  return {
    ...task,
    key: `${project?.key ?? "?"}-${task.number}`,
    assigneeName: assignee?.name ?? null,
    projectName: project?.name ?? "Unknown project",
  };
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const user = await requireOrgUser();
  await simulateLatency();
  return db.projects
    .filter((p) => p.orgId === user.orgId)
    .map((p) => {
      const tasks = db.tasks.filter((t) => t.projectId === p.id && t.orgId === user.orgId);
      return { ...p, totalTasks: tasks.length, openTasks: tasks.filter((t) => t.status !== "done").length };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * A project from another organization is reported as "not found", not
 * "forbidden", so the response doesn't confirm that the id exists.
 */
export async function getProjectWithTasks(projectId: string): Promise<{ project: Project; tasks: TaskView[] }> {
  const user = await requireOrgUser();
  await simulateLatency();
  const records = findProjectRecords(user.orgId, projectId);
  if (!records) notFound();
  return records;
}

/** A project and its tasks, only if the project belongs to `orgId`; otherwise null. */
export function findProjectRecords(orgId: string, projectId: string): { project: Project; tasks: TaskView[] } | null {
  const project = db.projects.find((p) => p.id === projectId && p.orgId === orgId);
  if (!project) return null;
  const tasks = db.tasks.filter((t) => t.projectId === project.id && t.orgId === orgId).map(toTaskView);
  return { project, tasks };
}

export async function listMyTasks(): Promise<TaskView[]> {
  const user = await requireOrgUser();
  await simulateLatency();
  return db.tasks
    .filter((t) => t.orgId === user.orgId && t.assigneeId === user.id)
    .map(toTaskView)
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
}

export async function listMembers() {
  const user = await requireOrgUser(["org_owner"]);
  await simulateLatency();
  return {
    members: db.users
      .filter((u) => u.orgId === user.orgId)
      .map(({ id, name, email, role }) => ({ id, name, email, role })),
    invitations: db.invitations.filter((i) => i.orgId === user.orgId),
  };
}

export async function getOverview() {
  const user = await requireOrgUser();
  await simulateLatency();
  const today = new Date().toISOString().slice(0, 10);
  const orgTasks = db.tasks.filter((t) => t.orgId === user.orgId);
  const open = orgTasks.filter((t) => t.status !== "done");
  return {
    projects: db.projects.filter((p) => p.orgId === user.orgId).length,
    openTasks: open.length,
    overdue: open.filter((t) => t.dueDate && t.dueDate < today).map(toTaskView),
    myOpenTasks: open.filter((t) => t.assigneeId === user.id).length,
    members: db.users.filter((u) => u.orgId === user.orgId).length,
    pendingInvites: db.invitations.filter((i) => i.orgId === user.orgId).length,
  };
}

/** Platform-admin only: the one place that reads across tenants. */
export async function listOrganizations() {
  await requireRole(["platform_admin"]);
  await simulateLatency();
  return db.organizations.map((o) => ({
    ...o,
    members: db.users.filter((u) => u.orgId === o.id).length,
    projects: db.projects.filter((p) => p.orgId === o.id).length,
  }));
}
