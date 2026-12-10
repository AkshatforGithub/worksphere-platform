import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, PageSkeleton } from "@/components/ui/feedback";
import { STATUS_COLUMNS, TaskCard } from "@/features/tasks/task-card";
import { AssistantDrawer } from "@/features/assistant/assistant-drawer";
import { getAiConfig, isAssistantEnabled } from "@/server/ai/config";
import { requireOrgUser } from "@/server/auth/session";
import { getProjectWithTasks } from "@/server/data/workspace";

export const metadata: Metadata = { title: "Project board" };

export default function ProjectBoardPage({ params }: PageProps<"/projects/[projectId]">) {
  return (
    <Suspense fallback={<PageSkeleton label="Loading project" />}>
      <Board params={params} />
    </Suspense>
  );
}

async function Board({ params }: Pick<PageProps<"/projects/[projectId]">, "params">) {
  const { projectId } = await params;
  // Returns 404 for projects in other organizations (tenant check in the data layer).
  const { project, tasks } = await getProjectWithTasks(projectId);
  const user = await requireOrgUser();
  const ai = getAiConfig();

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 text-muted">
        <Link href="/projects" className="hover:text-accent">projects</Link> / <span className="text-strong">{project.name}</span>
      </nav>
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">
            <span className="text-accent" aria-hidden="true">~/ </span>
            {project.name}
          </h1>
          <p className="mt-1 text-muted">{project.description}</p>
        </div>
        {/* The assistant is optional: when it's turned off the board works exactly the same. */}
        {isAssistantEnabled(ai) ? (
          <AssistantDrawer
            projectId={project.id}
            projectName={project.name}
            userId={user.id}
            modelLabel={ai.provider === "fake" ? "demo model with fixed answers" : `model ${ai.model}`}
          />
        ) : null}
      </div>
      {project.milestone ? (
        <Card className="mb-5 flex flex-wrap items-center gap-4 py-3">
          <p className="font-semibold text-strong">milestone · {project.milestone.name}</p>
          <div
            role="progressbar"
            aria-label={`${project.milestone.name} progress`}
            aria-valuenow={project.milestone.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-2 min-w-40 flex-1 bg-surface-2"
          >
            <div className="h-full bg-accent" style={{ width: `${project.milestone.progress}%` }} />
          </div>
          <span className="font-mono">{project.milestone.progress}%</span>
          {project.dueDate ? <span className="text-muted">due {project.dueDate}</span> : null}
        </Card>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {STATUS_COLUMNS.map((col) => {
          const colTasks = tasks.filter((t) => t.status === col.status);
          return (
            <section key={col.status} aria-labelledby={`col-${col.status}`} className="border border-line bg-bg p-2.5">
              <h2 id={`col-${col.status}`} className="mb-2.5 flex gap-1.5 px-1 text-[13px] font-semibold">
                <span className="text-muted" aria-hidden="true">#</span>
                {col.label}
                <span className="ml-auto font-normal text-muted">{colTasks.length}</span>
              </h2>
              <div className="flex flex-col gap-2.5">
                {colTasks.length === 0 ? <p className="px-1 py-3 text-xs text-muted">no tasks</p> : null}
                {colTasks.map((t) => (
                  <TaskCard key={t.id} task={t} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
