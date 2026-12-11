/** Workflow rules as the API returns them (apps/api/src/modules/workflows). */
import type { TaskPriority, TaskStatus } from "@/server/api/types";

export const WORKFLOW_TRIGGERS = ["task.created", "task.status_changed", "task.assigned", "comment.added"] as const;
export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

export const NOTIFY_TARGETS = ["assignee", "creator", "project_managers", "owners"] as const;
export type NotifyTarget = (typeof NOTIFY_TARGETS)[number];

export type RuleAction =
  | { type: "notify"; target: NotifyTarget; message?: string }
  | { type: "set_priority"; priority: TaskPriority }
  | { type: "assign"; userId: string };

export type WorkflowRule = {
  id: string;
  projectId: string;
  name: string;
  trigger: WorkflowTrigger;
  conditions: { status?: TaskStatus; priority?: TaskPriority };
  action: RuleAction;
  enabled: boolean;
  version: number;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  runsApplied: number;
};

export type WorkflowRun = { id: string; eventId: string; outcome: "applied" | "skipped" | "failed"; detail: string; createdAt: string };

export const TRIGGER_LABELS: Record<WorkflowTrigger, string> = {
  "task.created": "a task is created",
  "task.status_changed": "a task changes status",
  "task.assigned": "a task is assigned",
  "comment.added": "someone comments on a task",
};

export const TARGET_LABELS: Record<NotifyTarget, string> = {
  assignee: "the assignee",
  creator: "the task's creator",
  project_managers: "project managers",
  owners: "organization owners",
};

export const STATUS_LABELS: Record<TaskStatus, string> = { todo: "to do", in_progress: "in progress", review: "review", done: "done" };

/** One readable sentence: "When a task changes status to review, notify project managers." */
export function describeRule(rule: Pick<WorkflowRule, "trigger" | "conditions" | "action">, people: Record<string, string> = {}): string {
  const when: string[] = [];
  if (rule.conditions.status) when.push(`status is ${STATUS_LABELS[rule.conditions.status]}`);
  if (rule.conditions.priority) when.push(`priority is ${rule.conditions.priority}`);
  const then =
    rule.action.type === "notify"
      ? `notify ${TARGET_LABELS[rule.action.target]}`
      : rule.action.type === "set_priority"
        ? `set priority to ${rule.action.priority}`
        : `assign it to ${people[rule.action.userId] ?? "a teammate"}`;
  return `When ${TRIGGER_LABELS[rule.trigger]}${when.length ? ` and ${when.join(" and ")}` : ""}, ${then}.`;
}
