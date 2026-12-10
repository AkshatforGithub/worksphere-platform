import type { ReactNode } from "react";

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "ok" | "warn" | "danger" | "accent"; children: ReactNode }) {
  const tones = {
    neutral: "bg-surface-2 text-text",
    ok: "bg-ok-soft text-ok",
    warn: "bg-warn-soft text-warn",
    danger: "bg-danger-soft text-danger",
    accent: "bg-accent-soft text-accent",
  };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] font-semibold lowercase ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-ws border border-line bg-surface p-4 shadow-card ${className}`}>{children}</section>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end gap-4">
      <div>
        <h1 className="text-xl font-semibold">
          <span className="text-accent" aria-hidden="true">~/ </span>
          {title}
        </h1>
        {description ? <p className="mt-1 text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="ml-auto flex gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-ws border border-dashed border-line px-6 py-10 text-center">
      <p className="font-mono text-strong">{title}</p>
      {children ? <div className="mt-2 text-muted">{children}</div> : null}
    </div>
  );
}

/**
 * Safe error display: shows a fixed, friendly message and an optional
 * reference code, never the raw error text or stack trace.
 */
export function ErrorState({ reference, onRetry }: { reference?: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-ws border border-danger bg-danger-soft px-6 py-8 text-center">
      <p className="font-mono text-danger">error: something went wrong</p>
      <p className="mt-2 text-text">We couldn&apos;t load this page. Your data is safe; try again in a moment.</p>
      {reference ? <p className="mt-2 font-mono text-xs text-muted">ref: {reference}</p> : null}
      {onRetry ? (
        <button type="button" onClick={onRetry} className="mt-4 rounded-ws border border-line bg-surface px-3 py-1.5 font-mono text-[13px]">
          retry
        </button>
      ) : null}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-ws bg-surface-2 ${className}`} />;
}

/** Loading placeholder for a page body; announced once to screen readers. */
export function PageSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}…</span>
      <Skeleton className="mb-3 h-7 w-56" />
      <Skeleton className="mb-6 h-4 w-80" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    </div>
  );
}
