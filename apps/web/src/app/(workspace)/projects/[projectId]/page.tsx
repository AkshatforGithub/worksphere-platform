import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Badge, Card, PageSkeleton } from "@/components/ui/feedback";
import { buttonClass } from "@/components/ui/button";
import { STATUS_COLUMNS, TaskCard } from "@/features/tasks/task-card";
import { AssistantDrawer } from "@/features/assistant/assistant-drawer";
import { requireOrgUser } from "@/server/auth/session";
import { getProjectWithTasks } from "@/server/data/workspace";
import { getProjectHealth } from "@/server/data/analytics";
import { HealthCard } from "@/features/analytics/health-card";
import { BriefingPanel } from "@/features/analytics/briefing-panel";
import { approveTriageAction, assistantDecisionAction, cancelTriageAction, getAgentRunAction, listPendingActionsAction, projectBriefingAction, startTriageAction } from "@/server/actions";
import { listPendingActions } from "@/server/data/integrations";
import { PendingChanges } from "@/features/integrations/pending-changes";
import { getLatestRun } from "@/server/data/agents";
import { TriagePanel } from "@/features/agents/triage-panel";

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
        {user.role === "auditor" ? <Badge tone="warn">read-only</Badge> : null}
        <Link href={`/projects/${project.id}/rules`} className={buttonClass("secondary")}>
          workflow rules
        </Link>
        {/* The assistant is optional: when it's turned off the board works exactly the same.
            Auditors don't get it: it can propose changes, and their access is read-only. */}
        {user.features.assistant && user.role !== "auditor" ? (
          <AssistantDrawer
            projectId={project.id}
            projectName={project.name}
            userId={user.id}
            modelLabel={user.features.assistantModel ?? "assistant"}
          />
        ) : null}
      </div>
      {/* Analytics is optional too: it loads on its own and the board never waits for it. */}
      {user.features.analytics ? (
        <Suspense fallback={<Card className="mb-5 py-3 text-muted">loading health…</Card>}>
          <ProjectHealth projectId={project.id} />
        </Suspense>
      ) : null}
      {/* Changes the assistant or a connected AI client proposed for this person; hidden when there are none. */}
      <Suspense fallback={null}>
        <Pending projectId={project.id} />
      </Suspense>
      {/* The triage agent needs background jobs; owners and project managers only (the API enforces both). */}
      {user.features.agents?.includes("triage") && (user.role === "org_owner" || user.role === "project_manager") ? (
        <Suspense fallback={null}>
          <Triage projectId={project.id} />
        </Suspense>
      ) : null}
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

async function Triage({ projectId }: { projectId: string }) {
  return (
    <TriagePanel
      projectId={projectId}
      initialRun={await getLatestRun(projectId)}
      startAction={startTriageAction}
      getAction={getAgentRunAction}
      approveAction={approveTriageAction}
      cancelAction={cancelTriageAction}
    />
  );
}

async function ProjectHealth({ projectId }: { projectId: string }) {
  const result = await getProjectHealth(projectId);
  return (
    <HealthCard result={result}>
      {result.state === "ok" ? <BriefingPanel projectId={projectId} briefingAction={projectBriefingAction} /> : null}
    </HealthCard>
  );
}

async function Pending({ projectId }: { projectId: string }) {
  return <PendingChanges projectId={projectId} initial={await listPendingActions(projectId)} decideAction={assistantDecisionAction} listAction={listPendingActionsAction} />;
}
