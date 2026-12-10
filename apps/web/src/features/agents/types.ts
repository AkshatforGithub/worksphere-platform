/** The triage run as the API returns it (GET /agent-runs/:id). */
export type RunStatus =
  | "queued"
  | "gathering"
  | "planning"
  | "awaiting_approval"
  | "executing"
  | "completed"
  | "escalated"
  | "failed"
  | "cancelled"
  | "expired";

export const TERMINAL: readonly RunStatus[] = ["completed", "escalated", "failed", "cancelled", "expired"];

export type AgentAction = {
  id: string;
  type: "reassign" | "set_due_date" | "comment";
  taskId: string;
  taskKey: string;
  title: string;
  version: number;
  reason: string;
  toUserId?: string;
  toName?: string;
  dueDate?: string;
  body?: string;
};

export type AgentRun = {
  id: string;
  projectId: string;
  kind: string;
  status: RunStatus;
  goal: string;
  version: number;
  iterations: number;
  expiresAt: string;
  error: string | null;
  facts: { today: string; overdue: number; workloadSource: "analytics" | "database" } | null;
  plan: AgentAction[];
  rejected: { index: number; reason: string }[];
  planner: { mode: "model" | "rules"; model: string | null; attempts: number; fallbackReason: string | null } | null;
  approvedIds: string[];
  approvedBy: string | null;
  results: { actionId: string; status: "done" | "skipped" | "failed"; detail: string }[];
  summary: string | null;
  escalation: string | null;
};
