/**
 * Agent run loader for the board. Optional like analytics: if the API can't
 * answer, the board renders without the triage panel's history.
 */
import "server-only";
import type { AgentRun } from "@/features/agents/types";
import { apiAsUser, ApiError } from "@/server/api/client";

export async function getLatestRun(projectId: string): Promise<AgentRun | null> {
  try {
    const { data } = await apiAsUser<{ data: AgentRun[] }>(`/projects/${encodeURIComponent(projectId)}/agent-runs`);
    return data[0] ?? null;
  } catch (err) {
    if (err instanceof ApiError && err.status !== 401) return null;
    throw err;
  }
}

