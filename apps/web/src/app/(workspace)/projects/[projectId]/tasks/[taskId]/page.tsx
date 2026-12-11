import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Badge, Card, EmptyState, PageSkeleton } from "@/components/ui/feedback";
import { AttachmentsPanel } from "@/features/attachments/attachments-panel";
import { isOverdue } from "@/features/tasks/task-card";
import { completeUploadAction, deleteAttachmentAction, startUploadAction } from "@/server/actions";
import { requireOrgUser } from "@/server/auth/session";
import { getTaskDetail } from "@/server/data/integrations";

export const metadata: Metadata = { title: "Task" };

export default function TaskPage({ params }: PageProps<"/projects/[projectId]/tasks/[taskId]">) {
  return (
    <Suspense fallback={<PageSkeleton label="Loading task" />}>
      <TaskDetail params={params} />
    </Suspense>
  );
}

const STATUS_LABEL = { todo: "to do", in_progress: "in progress", review: "review", done: "done" } as const;

async function TaskDetail({ params }: Pick<PageProps<"/projects/[projectId]/tasks/[taskId]">, "params">) {
  const { projectId, taskId } = await params;
  // 404 for tasks in other organizations or in another project (checked in the loader and by the API).
  const [{ task, comments, attachments, storage }, user] = await Promise.all([getTaskDetail(projectId, taskId), requireOrgUser()]);
  const overdue = isOverdue(task);
  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 text-muted">
        <Link href="/projects" className="hover:text-accent">projects</Link> /{" "}
        <Link href={`/projects/${task.projectId}`} className="hover:text-accent">{task.projectName}</Link> / <span className="text-strong">{task.key}</span>
      </nav>
      <h1 className="text-xl font-semibold">
        <span className="font-mono text-accent">{task.key}</span> {task.title}
      </h1>
      <div className="mt-2 mb-5 flex flex-wrap items-center gap-2 text-sm text-muted">
        <Badge tone={task.status === "done" ? "ok" : "neutral"}>{STATUS_LABEL[task.status]}</Badge>
        <Badge tone={task.priority === "high" ? "danger" : task.priority === "medium" ? "warn" : "ok"}>{task.priority}</Badge>
        <span>{task.assigneeName ?? "unassigned"}</span>
        {task.dueDate ? <span className={overdue ? "font-semibold text-danger" : undefined}>{overdue ? "overdue · " : ""}due {task.dueDate}</span> : null}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
        <div className="flex flex-col gap-5">
          <Card>
            <h2 className="font-semibold text-strong">description</h2>
            <p className="mt-2 whitespace-pre-wrap">{task.description || <span className="text-muted">No description.</span>}</p>
          </Card>
          <Card>
            <h2 className="font-semibold text-strong">comments</h2>
            {comments.length === 0 ? (
              <div className="mt-3">
                <EmptyState title="no comments yet" />
              </div>
            ) : (
              <ul aria-label="Comments" className="mt-2 divide-y divide-line">
                {comments.map((c) => (
                  <li key={c.id} className="py-2">
                    <p className="text-xs text-muted">
                      <span className="font-semibold text-strong">{c.authorName}</span> · <time dateTime={c.createdAt}>{new Date(c.createdAt).toISOString().slice(0, 16).replace("T", " ")}</time>
                    </p>
                    <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <AttachmentsPanel
          taskId={task.id}
          initial={attachments}
          enabled={storage.driver !== "off"}
          maxBytes={storage.maxBytes}
          userId={user.id}
          canModerate={user.role === "org_owner" || user.role === "project_manager"}
          readOnly={user.role === "auditor"}
          startAction={startUploadAction}
          completeAction={completeUploadAction}
          deleteAction={deleteAttachmentAction}
        />
      </div>
    </>
  );
}
