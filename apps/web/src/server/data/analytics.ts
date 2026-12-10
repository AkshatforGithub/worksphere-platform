/**
 * Analytics loaders. Analytics is optional: when the service is down or switched
 * off these return an "unavailable" state instead of throwing, so the board and
 * everything else on the page still render.
 */
import "server-only";
import type { HealthResult, ProjectHealth } from "@/features/analytics/types";
import { apiAsUser, ApiError } from "@/server/api/client";

export async function getProjectHealth(projectId: string): Promise<HealthResult> {
  try {
    const { data } = await apiAsUser<{ data: ProjectHealth }>(`/projects/${encodeURIComponent(projectId)}/analytics/health`);
    return { state: "ok", health: data };
  } catch (err) {
    if (err instanceof ApiError && err.status !== 401) {
      return { state: "unavailable", message: err.status === 503 ? err.message : "Project health could not be loaded." };
    }
    throw err;
  }
}
