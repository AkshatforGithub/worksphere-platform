/**
 * Turns one project's records into the context the model answers from, and the
 * list of sources the UI shows next to each answer. Only records the caller is
 * already allowed to see (same organization, same project) ever get here.
 */
import type { Project } from "@/server/mock/db";
import type { TaskView } from "@/server/data/workspace";

export type AssistantSource = {
  key: string;
  title: string;
  status: TaskView["status"];
  priority: TaskView["priority"];
  assignee: string | null;
  dueDate: string | null;
  overdue: boolean;
};

export type ProjectContext = {
  projectName: string;
  today: string;
  sources: AssistantSource[];
  text: string;
};

export function buildProjectContext(project: Project, tasks: TaskView[], today: string): ProjectContext {
  const sources: AssistantSource[] = tasks
    .map((t) => ({
      key: t.key,
      title: t.title,
      status: t.status,
      priority: t.priority,
      assignee: t.assigneeName,
      dueDate: t.dueDate,
      overdue: t.status !== "done" && t.dueDate !== null && t.dueDate < today,
    }))
    .sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));

  const lines = [
    `Project: ${project.name} (key ${project.key}), status ${project.status}`,
    `Description: ${project.description || "none"}`,
    `Due: ${project.dueDate ?? "no due date"}`,
    project.milestone ? `Milestone: ${project.milestone.name}, ${project.milestone.progress}% complete` : "Milestone: none",
    `Today: ${today}`,
    `Tasks (${sources.length}):`,
    ...sources.map(
      (s) =>
        `- [${s.key}] ${s.title} | status ${s.status} | priority ${s.priority} | assignee ${s.assignee ?? "unassigned"} | due ${s.dueDate ?? "none"}${s.overdue ? " | OVERDUE" : ""}`,
    ),
  ];
  return { projectName: project.name, today, sources, text: lines.join("\n") };
}
