/** Typed state of a triage run. Stored as JSON in agent_runs.state and checkpointed after every node. */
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

export type OverdueTask = {
  id: string;
  key: string;
  title: string;
  status: string;
  priority: string;
  assigneeId: string | null;
  assigneeName: string | null;
  dueDate: string;
  daysOverdue: number;
  version: number;
};
export type Member = { id: string; name: string; role: string };
export type WorkloadRow = { userId: string; name: string; open: number; overdue: number };

export type Facts = { today: string; overdue: OverdueTask[]; members: Member[]; workload: WorkloadRow[]; workloadSource: "analytics" | "database" };

export type ProposedAction =
  | { id: string; type: "reassign"; taskId: string; taskKey: string; title: string; version: number; toUserId: string; toName: string; reason: string }
  | { id: string; type: "set_due_date"; taskId: string; taskKey: string; title: string; version: number; dueDate: string; reason: string }
  | { id: string; type: "comment"; taskId: string; taskKey: string; title: string; version: number; body: string; reason: string };

/** `taskVersion`: the task's version after this step changed it, so a later step on the same task isn't mistaken for a conflict. */
export type StepResult = { actionId: string; status: "done" | "skipped" | "failed"; detail: string; taskVersion?: number };

export type TriageState = {
  facts?: Facts;
  plan?: ProposedAction[];
  rejected?: { index: number; reason: string }[];
  planner?: { mode: "model" | "rules"; model?: string; attempts: number; fallbackReason?: string; feedback?: string[] };
  approvedIds?: string[];
  results?: StepResult[];
  summary?: string;
  escalation?: string;
};
