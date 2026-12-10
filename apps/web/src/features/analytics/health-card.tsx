import type { ReactNode } from "react";
import { Badge, Card } from "@/components/ui/feedback";
import type { HealthResult, HealthStatus } from "./types";

const TONE: Record<HealthStatus, "ok" | "warn" | "danger"> = { healthy: "ok", at_risk: "warn", critical: "danger" };
const LABEL: Record<HealthStatus, string> = { healthy: "healthy", at_risk: "at risk", critical: "critical" };

/**
 * Project health from the analytics service: a score, the reasons behind it and
 * a forecast. Every number here is computed, not generated. `children` holds the
 * optional AI briefing.
 */
export function HealthCard({ result, children }: { result: HealthResult; children?: ReactNode }) {
  if (result.state === "unavailable") {
    return (
      <Card className="mb-5 py-3">
        <p className="text-muted" role="status">
          <span className="font-semibold text-strong">health</span> · {result.message}
        </p>
      </Card>
    );
  }
  const h = result.health;
  const maxWeek = Math.max(1, ...h.throughput.map((w) => w.completed));
  return (
    <Card className="mb-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-semibold text-strong">health</h2>
        <span className="font-mono text-2xl text-strong" aria-label={`Health score ${h.score} out of 100`}>
          {h.score}
          <span className="text-sm text-muted">/100</span>
        </span>
        <Badge tone={TONE[h.status]}>{LABEL[h.status]}</Badge>
        <dl className="ml-auto flex flex-wrap gap-x-5 gap-y-1 text-xs">
          <Stat label="open" value={h.counts.open} />
          <Stat label="overdue" value={h.counts.overdue} />
          <Stat label="due in 7d" value={h.counts.dueSoon} />
          <Stat label="cycle median" value={h.cycleTime.medianDays === null ? "–" : `${h.cycleTime.medianDays}d`} />
          <Stat label="finish forecast" value={h.forecast.finishDate ?? "no pace yet"} />
        </dl>
      </div>
      {h.reasons.length > 0 ? (
        <ul className="mt-3 space-y-1" aria-label="What lowers the score">
          {h.reasons.map((r) => (
            <li key={r.code} className="flex flex-wrap gap-x-2 text-sm">
              <span className="w-9 shrink-0 font-mono text-danger">{r.impact}</span>
              <span>{r.message}</span>
              {r.taskKeys.length ? <span className="font-mono text-xs text-muted">{r.taskKeys.slice(0, 6).join(" ")}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted">Nothing is pulling the score down.</p>
      )}
      <div className="mt-3 flex items-end gap-1" role="img" aria-label={`Completed per week: ${h.throughput.map((w) => `${w.week} ${w.completed}`).join(", ")}`}>
        {h.throughput.map((w) => (
          <div key={w.week} className="flex flex-col items-center gap-1">
            <div className="w-6 bg-accent" style={{ height: `${4 + (w.completed / maxWeek) * 28}px` }} />
            <span className="font-mono text-[10px] text-muted">{w.week.slice(-3)}</span>
          </div>
        ))}
        <span className="ml-2 text-xs text-muted">completed per week</span>
      </div>
      {children}
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex gap-1">
      <dt className="text-muted">{label}</dt>
      <dd className="font-mono text-strong">{value}</dd>
    </div>
  );
}
