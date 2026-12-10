import type { Metadata } from "next";
import { Suspense } from "react";
import { Badge, Card, EmptyState, PageHeader, PageSkeleton } from "@/components/ui/feedback";
import { InviteMemberForm } from "@/features/members/invite-member-form";
import { ROLE_LABELS } from "@/lib/auth/roles";
import { inviteMemberAction } from "@/server/actions";
import { listMembers } from "@/server/data/workspace";

export const metadata: Metadata = { title: "Members" };

export default function MembersPage() {
  return (
    <>
      <PageHeader title="members" description="People in your organization and pending invitations. Owners only." />
      <Suspense fallback={<PageSkeleton label="Loading members" />}>
        <Members />
      </Suspense>
    </>
  );
}

async function Members() {
  // listMembers enforces the org_owner role itself (redirects others to /forbidden).
  const { members, invitations } = await listMembers();
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="flex flex-col gap-6">
        <Card className="p-0">
          <ul aria-label="Members">
            {members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-strong">{m.name}</p>
                  <p className="truncate font-mono text-xs text-muted">{m.email}</p>
                </div>
                <Badge tone={m.role === "org_owner" ? "accent" : "neutral"}>{ROLE_LABELS[m.role]}</Badge>
              </li>
            ))}
          </ul>
        </Card>
        <section aria-labelledby="pending-heading">
          <h2 id="pending-heading" className="mb-2 text-sm font-semibold">pending invitations</h2>
          {invitations.length === 0 ? (
            <EmptyState title="no pending invitations" />
          ) : (
            <Card className="p-0">
              <ul aria-label="Pending invitations">
                {invitations.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                    <span className="min-w-0 flex-1 truncate font-mono">{i.email}</span>
                    <Badge tone="warn">{ROLE_LABELS[i.role]}</Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </section>
      </div>
      <Card className="self-start">
        <h2 className="mb-1 text-sm font-semibold">invite someone</h2>
        <p className="mb-3 text-xs text-muted">Invitation emails are sent from Assessment 08; for now the invite is recorded.</p>
        <InviteMemberForm action={inviteMemberAction} />
      </Card>
    </div>
  );
}
