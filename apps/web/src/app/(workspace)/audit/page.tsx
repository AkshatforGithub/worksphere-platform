import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { buttonClass } from "@/components/ui/button";
import { Badge, Card, EmptyState, PageHeader, PageSkeleton } from "@/components/ui/feedback";
import { FormAlert } from "@/components/ui/form-field";
import type { AuditEvent, AuditFilters } from "@/features/audit/types";
import { getAuditLog } from "@/server/data/workflows";

export const metadata: Metadata = { title: "Audit log" };

const FILTER_KEYS = ["action", "entityType", "actorId", "from", "to"] as const;
const ENTITY_TYPES = ["task", "project", "invitation", "membership", "workflow_rule", "assistant_action", "agent_run", "dead_letter_job", "api_token", "attachment", "session"];

export default function AuditPage({ searchParams }: PageProps<"/audit">) {
  return (
    <>
      <PageHeader title="audit log" description="Every important change in your organization: who, what, when, and the values before and after. Read-only; entries can't be edited or deleted." />
      <Suspense fallback={<PageSkeleton label="Loading audit log" />}>
        <AuditLog searchParams={searchParams} />
      </Suspense>
    </>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function AuditLog({ searchParams }: Pick<PageProps<"/audit">, "searchParams">) {
  const sp = await searchParams;
  const filters: AuditFilters = Object.fromEntries(FILTER_KEYS.map((k) => [k, one(sp[k])]).filter(([, v]) => v));
  const page = Math.max(1, Number.parseInt(one(sp.page) ?? "1", 10) || 1);
  // The API validates the filters; a bad one comes back as a message above an empty list.
  const { result, error, members } = await getAuditLog({ ...filters, page });
  const pageHref = (p: number) => `/audit?${new URLSearchParams({ ...(filters as Record<string, string>), page: String(p) })}`;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <form method="get" action="/audit" aria-label="Filter the audit log" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(5,minmax(0,1fr))_auto] lg:items-end">
          <Filter label="Action" name="action" defaultValue={filters.action} placeholder="e.g. task.deleted" />
          <label className="flex flex-col gap-1 text-xs font-semibold text-strong">
            Entity
            <select name="entityType" defaultValue={filters.entityType ?? ""} className="rounded-ws border border-line bg-surface px-3 py-2 font-normal text-strong">
              <option value="">any</option>
              {ENTITY_TYPES.map((t) => (
                <option key={t} value={t}>{t.replace("_", " ")}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-strong">
            Who
            <select name="actorId" defaultValue={filters.actorId ?? ""} className="rounded-ws border border-line bg-surface px-3 py-2 font-normal text-strong">
              <option value="">anyone</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </label>
          <Filter label="From" name="from" type="date" defaultValue={filters.from} />
          <Filter label="To" name="to" type="date" defaultValue={filters.to} />
          <div className="flex gap-2">
            <button type="submit" className={buttonClass("primary")}>filter</button>
            <Link href="/audit" className={buttonClass("ghost")}>clear</Link>
          </div>
        </form>
      </Card>

      {error ? <FormAlert tone="error">{error}</FormAlert> : null}
      {result && result.data.length === 0 ? <EmptyState title="no entries match">Try a wider date range or fewer filters.</EmptyState> : null}
      {result && result.data.length > 0 ? (
        <>
          <Card className="overflow-x-auto p-0">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Audit log entries, newest first</caption>
              <thead className="border-b border-line text-xs text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 font-semibold">when (UTC)</th>
                  <th scope="col" className="px-4 py-2 font-semibold">who</th>
                  <th scope="col" className="px-4 py-2 font-semibold">action</th>
                  <th scope="col" className="px-4 py-2 font-semibold">entity</th>
                  <th scope="col" className="px-4 py-2 font-semibold">change</th>
                </tr>
              </thead>
              <tbody>
                {result.data.map((e) => (
                  <Row key={e.id} event={e} />
                ))}
              </tbody>
            </table>
          </Card>
          <nav aria-label="Audit log pages" className="flex items-center gap-3 text-sm">
            <span className="text-muted">
              page {result.meta.page} of {result.meta.totalPages} · {result.meta.total} entries
            </span>
            {result.meta.page > 1 ? <Link className={buttonClass("ghost")} href={pageHref(result.meta.page - 1)}>previous</Link> : null}
            {result.meta.page < result.meta.totalPages ? <Link className={buttonClass("ghost")} href={pageHref(result.meta.page + 1)}>next</Link> : null}
          </nav>
        </>
      ) : null}
    </div>
  );
}

function Filter({ label, ...rest }: { label: string; name: string; type?: string; defaultValue?: string; placeholder?: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-semibold text-strong">
      {label}
      <input {...rest} className="rounded-ws border border-line bg-surface px-3 py-2 font-normal text-strong placeholder:text-muted" />
    </label>
  );
}

function Row({ event: e }: { event: AuditEvent }) {
  const tone = e.action.endsWith(".deleted") || e.action.endsWith(".revoked") ? "danger" : e.action.endsWith(".created") ? "ok" : "neutral";
  return (
    <tr className="border-b border-line align-top last:border-0">
      <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">
        <time dateTime={e.createdAt}>{new Date(e.createdAt).toISOString().slice(0, 19).replace("T", " ")}</time>
      </td>
      <td className="px-4 py-2">{e.actorName ?? <span className="text-muted">system</span>}</td>
      <td className="px-4 py-2">
        <Badge tone={tone}>{e.action}</Badge>
      </td>
      <td className="px-4 py-2 font-mono text-xs">
        {e.entityType} · {e.entityId}
      </td>
      <td className="px-4 py-2">
        {e.before || e.after ? (
          <details>
            <summary className="cursor-pointer text-xs text-accent">show values</summary>
            <div className="mt-1 grid gap-2 text-xs sm:grid-cols-2">
              <pre className="overflow-x-auto whitespace-pre-wrap bg-surface-2 p-2" aria-label="Before">{e.before ? JSON.stringify(e.before, null, 2) : "—"}</pre>
              <pre className="overflow-x-auto whitespace-pre-wrap bg-surface-2 p-2" aria-label="After">{e.after ? JSON.stringify(e.after, null, 2) : "—"}</pre>
            </div>
            {e.requestId ? <p className="mt-1 font-mono text-[11px] text-muted">request {e.requestId}</p> : null}
          </details>
        ) : (
          <span className="text-xs text-muted">—</span>
        )}
      </td>
    </tr>
  );
}
