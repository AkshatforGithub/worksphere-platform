import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/ui/feedback";
import { RulesPanel } from "@/features/workflows/rules-panel";
import { can } from "@/lib/auth/roles";
import { createWorkflowRuleAction, deleteWorkflowRuleAction, listWorkflowRunsAction, setWorkflowRuleEnabledAction } from "@/server/actions";
import { requireOrgUser } from "@/server/auth/session";
import { getProjectRules } from "@/server/data/workflows";

export const metadata: Metadata = { title: "Workflow rules" };

export default function WorkflowRulesPage({ params }: PageProps<"/projects/[projectId]/rules">) {
  return (
    <Suspense fallback={<PageSkeleton label="Loading rules" />}>
      <Rules params={params} />
    </Suspense>
  );
}

async function Rules({ params }: Pick<PageProps<"/projects/[projectId]/rules">, "params">) {
  const { projectId } = await params;
  // 404 for another organization's project (the API's tenant check).
  const [{ project, rules, members }, user] = await Promise.all([getProjectRules(projectId), requireOrgUser()]);
  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 text-muted">
        <Link href="/projects" className="hover:text-accent">projects</Link> /{" "}
        <Link href={`/projects/${project.id}`} className="hover:text-accent">{project.name}</Link> / <span className="text-strong">rules</span>
      </nav>
      <h1 className="mb-1 text-xl font-semibold">
        <span className="text-accent" aria-hidden="true">~/ </span>workflow rules
      </h1>
      <p className="mb-5 text-muted">Automate routine follow-ups in {project.name}. Every change a rule makes shows up in the activity history.</p>
      <RulesPanel
        projectId={project.id}
        initial={rules}
        people={members.filter((m) => m.role !== "auditor")}
        canManage={can(user.role, "workflow:manage")}
        createAction={createWorkflowRuleAction}
        setEnabledAction={setWorkflowRuleEnabledAction}
        deleteAction={deleteWorkflowRuleAction}
        runsAction={listWorkflowRunsAction}
      />
    </>
  );
}
