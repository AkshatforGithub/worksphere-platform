/** Shapes returned by the WorkSphere API that the web app uses. */
import type { Role } from "@/lib/auth/roles";

export type TaskStatus = "todo" | "in_progress" | "review" | "done";
export type TaskPriority = "low" | "medium" | "high";

export type TaskView = {
  id: string;
  key: string;
  number: number;
  projectId: string;
  projectKey: string;
  projectName: string;
  parentId: string | null;
  milestoneId: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId: string | null;
  assigneeName: string | null;
  dueDate: string | null;
  version: number;
  commentCount: number;
};

export type ProjectSummary = {
  id: string;
  key: string;
  name: string;
  description: string;
  status: "active" | "on_hold" | "completed";
  dueDate: string | null;
  createdAt: string;
  totalTasks: number;
  openTasks: number;
  milestone: { id: string; name: string; dueDate: string | null; progress: number } | null;
};

export type Member = { id: string; name: string; email: string; role: Exclude<Role, "platform_admin"> };
export type Invitation = { id: string; email: string; role: "project_manager" | "member" | "auditor"; createdAt: string };
export type OrganizationRow = { id: string; name: string; slug: string; plan: string; createdAt: string; members: number; projects: number };
export type Overview = {
  projects: number;
  openTasks: number;
  overdue: number;
  myOpenTasks: number;
  members: number;
  pendingInvites: number;
  overdueTasks: TaskView[];
};
export type Page<T> = { data: T[]; meta: { page: number; pageSize: number; total: number; totalPages: number } };
