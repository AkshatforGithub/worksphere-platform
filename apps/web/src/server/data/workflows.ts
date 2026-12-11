/** Loaders for the workflow rules page and the audit log. */
import "server-only";
import { notFound } from "next/navigation";
import type { AuditEvent, AuditFilters } from "@/features/audit/types";
import type { WorkflowRule } from "@/features/workflows/types";
import { apiAsUser, ApiError } from "@/server/api/client";
import type { Member, Page, ProjectSummary } from "@/server/api/types";
import { requireOrgUser } from "@/server/auth/session";

/** A project's rules plus the people an "assign" rule may name. Another organization's project is a 404 page. */
export async function getProjectRules(projectId: string): Promise<{ project: ProjectSummary; rules: WorkflowRule[]; members: Member[] }> {
  await requireOrgUser();
  const id = encodeURIComponent(projectId);
  try {
    const [project, rules, members] = await Promise.all([
      apiAsUser<{ data: ProjectSummary }>(`/projects/${id}`),
      apiAsUser<{ data: WorkflowRule[] }>(`/projects/${id}/workflow-rules`),
      apiAsUser<{ data: Member[] }>("/members"),
    ]);
    return { project: project.data, rules: rules.data, members: members.data };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
}

export type AuditPage = { result: Page<AuditEvent> | null; error: string | null; members: Member[] };

/** The audit log for owners and auditors. A filter the API rejects is shown as a message, not an error page. */
export async function getAuditLog(filters: AuditFilters): Promise<AuditPage> {
  await requireOrgUser(["org_owner", "auditor"]);
  const params = new URLSearchParams({ pageSize: "50" });
  for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== "") params.set(k, String(v));
  const members = (await apiAsUser<{ data: Member[] }>("/members")).data;
  try {
    return { result: await apiAsUser<Page<AuditEvent>>(`/audit-events?${params}`), error: null, members };
  } catch (err) {
    if (err instanceof ApiError && err.status === 400) {
      return { result: null, error: Object.values(err.details ?? {})[0] ?? err.message, members };
    }
    throw err;
  }
}
