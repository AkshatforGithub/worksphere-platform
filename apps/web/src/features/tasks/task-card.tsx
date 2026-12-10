import Link from "next/link";
import { Badge } from "@/components/ui/feedback";
import type { TaskView } from "@/server/api/types";

export const STATUS_COLUMNS = [
  { status: "todo", label: "to do" },
  { status: "in_progress", label: "in progress" },
  { status: "review", label: "review" },
  { status: "done", label: "done" },
] as const;

const PRIORITY_TONE = { high: "danger", medium: "warn", low: "ok" } as const;

export function isOverdue(task: Pick<TaskView, "dueDate" | "status">, today = new Date().toISOString().slice(0, 10)): boolean {
  return task.status !== "done" && task.dueDate !== null && task.dueDate < today;
}

function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
}

export function TaskCard({ task, showProject = false }: { task: TaskView; showProject?: boolean }) {
  const overdue = isOverdue(task);
  return (
    <article id={`task-${task.key}`} className="scroll-mt-4 rounded-ws border border-line bg-surface p-3 shadow-card" aria-label={`${task.key}: ${task.title}`}>
      <p className="font-mono text-[11px] text-muted">
        {task.key}
        {showProject ? ` · ${task.projectName}` : ""}
      </p>
      <p className="mt-1 mb-3 font-semibold text-strong">
        <Link href={`/projects/${task.projectId}/tasks/${task.id}`} className="hover:text-accent hover:underline">
          {task.title}
        </Link>
      </p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <Badge tone={PRIORITY_TONE[task.priority]}>{task.priority}</Badge>
        {task.dueDate ? (
          <span className={overdue ? "font-semibold text-danger" : undefined}>
            {overdue ? "overdue · " : ""}
            <time dateTime={task.dueDate}>{formatDate(task.dueDate)}</time>
          </span>
        ) : null}
        <span className="ml-auto">{task.assigneeName ?? "unassigned"}</span>
      </div>
    </article>
  );
}
