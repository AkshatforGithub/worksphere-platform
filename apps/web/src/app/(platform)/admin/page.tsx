import type { Metadata } from "next";
import { Suspense } from "react";
import { Badge, Card, PageHeader, PageSkeleton } from "@/components/ui/feedback";
import { listOrganizations } from "@/server/data/workspace";

export const metadata: Metadata = { title: "Organizations" };

export default function AdminPage() {
  return (
    <>
      <PageHeader title="organizations" description="Every tenant on the platform. Visible to platform admins only." />
      <Suspense fallback={<PageSkeleton label="Loading organizations" />}>
        <OrganizationsTable />
      </Suspense>
    </>
  );
}

async function OrganizationsTable() {
  const orgs = await listOrganizations();
  return (
    <Card className="overflow-x-auto p-0">
      <table className="w-full text-left">
        <caption className="sr-only">Organizations</caption>
        <thead className="border-b border-line font-mono text-xs text-muted">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-medium">name</th>
            <th scope="col" className="px-4 py-2.5 font-medium">slug</th>
            <th scope="col" className="px-4 py-2.5 font-medium">plan</th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">members</th>
            <th scope="col" className="px-4 py-2.5 text-right font-medium">projects</th>
            <th scope="col" className="px-4 py-2.5 font-medium">created</th>
          </tr>
        </thead>
        <tbody>
          {orgs.map((o) => (
            <tr key={o.id} className="border-b border-line last:border-0">
              <th scope="row" className="px-4 py-3 font-semibold text-strong">{o.name}</th>
              <td className="px-4 py-3 font-mono text-muted">{o.slug}</td>
              <td className="px-4 py-3"><Badge tone="accent">{o.plan}</Badge></td>
              <td className="px-4 py-3 text-right">{o.members}</td>
              <td className="px-4 py-3 text-right">{o.projects}</td>
              <td className="px-4 py-3 font-mono text-muted">{o.createdAt}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
