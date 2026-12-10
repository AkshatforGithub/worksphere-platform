import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Badge, Card, EmptyState, PageHeader, PageSkeleton } from "@/components/ui/feedback";
import { CreateProjectForm } from "@/features/projects/create-project-form";
import { can } from "@/lib/auth/roles";
import { requireOrgUser } from "@/server/auth/session";
import { listProjects } from "@/server/data/workspace";

export const metadata: Metadata = { title: "Projects" };

const STATUS_TONE = { active: "ok", on_hold: "warn", completed: "neutral" } as const;

export default function ProjectsPage() {
  return (
    <>
      <PageHeader title="projects" description="Everything your organization is working on." />
      <Suspense fallback={<PageSkeleton label="Loading projects" />}>
        <ProjectsBody />
      </Suspense>
    </>
  );
}

async function ProjectsBody() {
  const user = await requireOrgUser();
  const projects = await listProjects();
  // Hiding the form is for clarity only; createProjectAction re-checks the permission.
  const canCreate = can(user.role, "project:create");

  return (
    <div className={canCreate ? "grid gap-6 lg:grid-cols-[1fr_320px]" : undefined}>
      <section aria-label="Project list">
        {projects.length === 0 ? (
          <EmptyState title="no projects yet">{canCreate ? "Create the first one with the form." : "Your manager hasn't created any projects yet."}</EmptyState>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {projects.map((p) => (
              <li key={p.id}>
                <Card className="h-full">
                  <div className="flex items-start gap-2">
                    <span className="bg-accent-soft px-1.5 py-0.5 font-mono text-xs font-bold text-accent">{p.key}</span>
                    <Link href={`/projects/${p.id}`} className="font-semibold text-strong hover:text-accent hover:underline">
                      {p.name}
                    </Link>
                    <span className="ml-auto">
                      <Badge tone={STATUS_TONE[p.status]}>{p.status.replace("_", " ")}</Badge>
                    </span>
                  </div>
                  {p.description ? <p className="mt-2 text-muted">{p.description}</p> : null}
                  <p className="mt-3 font-mono text-xs text-muted">
                    {p.openTasks} open / {p.totalTasks} tasks{p.dueDate ? ` · due ${p.dueDate}` : ""}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
      {canCreate ? (
        <Card className="self-start">
          <h2 className="mb-3 text-sm font-semibold">new project</h2>
          <CreateProjectForm />
        </Card>
      ) : null}
    </div>
  );
}
