/**
 * Data loaders for workspace pages. Each one resolves the signed-in user and
 * calls the API as that user; the API applies the role and tenant checks, so a
 * caller can never read another organization's data by passing a different id.
 */
import "server-only";
import { notFound } from "next/navigation";
import { apiAsUser, ApiError } from "@/server/api/client";
import type { Invitation, Member, OrganizationRow, Overview, Page, ProjectSummary, TaskView } from "@/server/api/types";
import { requireOrgUser, requireRole } from "@/server/auth/session";

export type { ProjectSummary, TaskView } from "@/server/api/types";

export async function listProjects(): Promise<ProjectSummary[]> {
  await requireOrgUser();
  return (await apiAsUser<Page<ProjectSummary>>("/projects?pageSize=100")).data;
}

/** Another organization's project comes back from the API as 404, shown as "not found". */
export async function getProjectWithTasks(projectId: string): Promise<{ project: ProjectSummary; tasks: TaskView[] }> {
  await requireOrgUser();
  const id = encodeURIComponent(projectId);
  try {
    const [project, tasks] = await Promise.all([
      apiAsUser<{ data: ProjectSummary }>(`/projects/${id}`),
      apiAsUser<Page<TaskView>>(`/projects/${id}/tasks?pageSize=200&topLevel=true`),
    ]);
    return { project: project.data, tasks: tasks.data };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
}

export async function listMyTasks(): Promise<TaskView[]> {
  await requireOrgUser();
  return (await apiAsUser<Page<TaskView>>("/tasks?assignee=me&sort=due&pageSize=200")).data;
}

export async function listMembers(): Promise<{ members: Member[]; invitations: Invitation[] }> {
  await requireOrgUser(["org_owner"]);
  const [members, invitations] = await Promise.all([apiAsUser<{ data: Member[] }>("/members"), apiAsUser<{ data: Invitation[] }>("/invitations")]);
  return { members: members.data, invitations: invitations.data };
}

export async function getOverview(): Promise<Omit<Overview, "overdue" | "overdueTasks"> & { overdue: TaskView[] }> {
  await requireOrgUser();
  const { overdueTasks, ...counts } = (await apiAsUser<{ data: Overview }>("/overview")).data;
  return { ...counts, overdue: overdueTasks };
}

/** Platform-admin only: the one place that reads across tenants. */
export async function listOrganizations(): Promise<OrganizationRow[]> {
  await requireRole(["platform_admin"]);
  return (await apiAsUser<{ data: OrganizationRow[] }>("/organizations")).data;
}
