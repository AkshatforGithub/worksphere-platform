/**
 * Loaders for the integrations page, the task page and the board's pending
 * changes. Optional pieces (pending proposals) degrade to empty when the API
 * can't answer, so the page still renders.
 */
import "server-only";
import { notFound } from "next/navigation";
import type { Attachment } from "@/features/attachments/types";
import type { IntegrationsOverview, PendingAction } from "@/features/integrations/types";
import { apiAsUser, ApiError } from "@/server/api/client";
import type { TaskView } from "@/server/api/types";
import { requireOrgUser } from "@/server/auth/session";

export type TaskComment = { id: string; authorName: string; body: string; createdAt: string };

export async function getIntegrations(): Promise<IntegrationsOverview> {
  await requireOrgUser();
  return (await apiAsUser<{ data: IntegrationsOverview }>("/me/integrations")).data;
}

/** One task with its comments and files; another organization's task is a 404 page. */
export async function getTaskDetail(projectId: string, taskId: string) {
  await requireOrgUser();
  const id = encodeURIComponent(taskId);
  try {
    const [task, comments, attachments, settings] = await Promise.all([
      apiAsUser<{ data: TaskView }>(`/tasks/${id}`),
      apiAsUser<{ data: TaskComment[] }>(`/tasks/${id}/comments`),
      apiAsUser<{ data: Attachment[] }>(`/tasks/${id}/attachments`),
      apiAsUser<{ data: IntegrationsOverview }>("/me/integrations"),
    ]);
    // The URL's project must be the task's project.
    if (task.data.projectId !== projectId) notFound();
    return { task: task.data, comments: comments.data, attachments: attachments.data, storage: settings.data.storage };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
}

export async function listPendingActions(projectId: string): Promise<PendingAction[]> {
  try {
    return (await apiAsUser<{ data: PendingAction[] }>(`/assistant/actions?projectId=${encodeURIComponent(projectId)}`)).data;
  } catch (err) {
    if (err instanceof ApiError && err.status !== 401) return [];
    throw err;
  }
}
