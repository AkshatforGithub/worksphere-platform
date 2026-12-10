import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, EmptyState, PageHeader, PageSkeleton } from "@/components/ui/feedback";
import { TaskCard } from "@/features/tasks/task-card";
import { ROLE_LABELS } from "@/lib/auth/roles";
import { requireOrgUser } from "@/server/auth/session";
import { getOverview } from "@/server/data/workspace";

export const metadata: Metadata = { title: "Overview" };

export default function DashboardPage() {
  return (
    <Suspense fallback={<PageSkeleton label="Loading overview" />}>
      <Overview />
    </Suspense>
  );
}

function Stat({ label, value, href }: { label: string; value: number; href?: string }) {
  const body = (
    <>
      <p className="font-mono text-xs text-muted">{label}</p>
      <p className="mt-1 font-mono text-3xl font-bold text-strong">{value}</p>
    </>
  );
  return (
    <Card>
      {href ? (
        <Link href={href} className="block hover:text-accent">
          {body}
        </Link>
      ) : (
        body
      )}
    </Card>
  );
}

/** One page, three role-specific views: the stats shown depend on what each role is responsible for. */
async function Overview() {
  const user = await requireOrgUser();
  const o = await getOverview();
  const first = user.name.split(" ")[0];

  return (
    <>
      <PageHeader title={`hello, ${first.toLowerCase()}`} description={`${user.orgName} · ${ROLE_LABELS[user.role]}`} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {user.role === "org_owner" ? (
          <>
            <Stat label="members" value={o.members} href="/members" />
            <Stat label="pending invites" value={o.pendingInvites} href="/members" />
            <Stat label="projects" value={o.projects} href="/projects" />
            <Stat label="overdue tasks" value={o.overdue.length} />
          </>
        ) : user.role === "project_manager" ? (
          <>
            <Stat label="projects" value={o.projects} href="/projects" />
            <Stat label="open tasks" value={o.openTasks} />
            <Stat label="overdue tasks" value={o.overdue.length} />
            <Stat label="assigned to me" value={o.myOpenTasks} href="/my-tasks" />
          </>
        ) : (
          <>
            <Stat label="assigned to me" value={o.myOpenTasks} href="/my-tasks" />
            <Stat label="overdue in org" value={o.overdue.length} />
          </>
        )}
      </div>
      <h2 className="mb-3 text-sm font-semibold">overdue</h2>
      {o.overdue.length === 0 ? (
        <EmptyState title="nothing overdue">Every open task is on schedule.</EmptyState>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {o.overdue.map((t) => (
            <TaskCard key={t.id} task={t} showProject />
          ))}
        </div>
      )}
    </>
  );
}
