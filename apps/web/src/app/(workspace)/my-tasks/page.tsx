import type { Metadata } from "next";
import { Suspense } from "react";
import { EmptyState, PageHeader, PageSkeleton } from "@/components/ui/feedback";
import { STATUS_COLUMNS, TaskCard } from "@/features/tasks/task-card";
import { listMyTasks } from "@/server/data/workspace";

export const metadata: Metadata = { title: "My tasks" };

export default function MyTasksPage() {
  return (
    <>
      <PageHeader title="my tasks" description="Tasks assigned to you across your organization's projects, soonest due first." />
      <Suspense fallback={<PageSkeleton label="Loading your tasks" />}>
        <MyTasks />
      </Suspense>
    </>
  );
}

async function MyTasks() {
  const tasks = await listMyTasks();
  if (tasks.length === 0) {
    return <EmptyState title="nothing assigned to you">When someone assigns you a task it shows up here.</EmptyState>;
  }
  return (
    <div className="flex flex-col gap-6">
      {STATUS_COLUMNS.map((col) => {
        const group = tasks.filter((t) => t.status === col.status);
        if (group.length === 0) return null;
        return (
          <section key={col.status} aria-labelledby={`my-${col.status}`}>
            <h2 id={`my-${col.status}`} className="mb-2 text-sm font-semibold">
              <span className="text-muted" aria-hidden="true"># </span>
              {col.label} <span className="font-normal text-muted">({group.length})</span>
            </h2>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {group.map((t) => (
                <TaskCard key={t.id} task={t} showProject />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
