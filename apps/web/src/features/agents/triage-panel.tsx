"use client";

import { useEffect, useState, useTransition } from "react";
import { Badge, Card } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/action-result";
import { useHints, useLiveStatus } from "@/features/live/bus";
import { TERMINAL, type AgentAction, type AgentRun, type RunStatus } from "./types";

type Props = {
  projectId: string;
  initialRun: AgentRun | null;
  startAction: (input: { projectId: string; goal?: string }) => Promise<ActionResult<AgentRun>>;
  getAction: (input: { runId: string }) => Promise<ActionResult<AgentRun>>;
  approveAction: (input: { runId: string; version: number; actionIds: string[] }) => Promise<ActionResult<AgentRun>>;
  cancelAction: (input: { runId: string; version: number }) => Promise<ActionResult<AgentRun>>;
};

const STATUS_TEXT: Record<RunStatus, string> = {
  queued: "queued",
  gathering: "reading the project",
  planning: "planning",
  awaiting_approval: "waiting for your approval",
  executing: "applying approved changes",
  completed: "completed",
  escalated: "needs a person",
  failed: "failed",
  cancelled: "discarded",
  expired: "expired",
};
const STATUS_TONE: Partial<Record<RunStatus, "ok" | "warn" | "danger" | "accent">> = {
  awaiting_approval: "accent",
  completed: "ok",
  escalated: "warn",
  failed: "danger",
};
const POLL_MS = 2_500;

function describe(a: AgentAction): string {
  if (a.type === "reassign") return `reassign to ${a.toName}`;
  if (a.type === "set_due_date") return `move due date to ${a.dueDate}`;
  return `comment: “${a.body}”`;
}

/**
 * The triage agent on the board: it reads the overdue work, proposes concrete
 * changes, and waits. Nothing changes until a person ticks the changes they
 * want and approves; those are then made as that person, with the usual
 * permission checks and activity history.
 */
export function TriagePanel({ projectId, initialRun, startAction, getAction, approveAction, cancelAction }: Props) {
  const [run, setRun] = useState<AgentRun | null>(initialRun);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialRun?.plan.map((a) => a.id)));
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const live = useLiveStatus();

  const active = run !== null && !TERMINAL.includes(run.status);
  const working = active && run.status !== "awaiting_approval";

  const show = (next: AgentRun) => {
    // A fresh plan: pre-tick every proposed change.
    if (next.status === "awaiting_approval" && (run?.id !== next.id || run.status !== "awaiting_approval")) setSelected(new Set(next.plan.map((a) => a.id)));
    setRun(next);
  };
  const reload = async (runId: string) => {
    const res = await getAction({ runId });
    if (res.ok) show(res.data);
  };

  useHints((h) => {
    if (h.type === "agent.run" && run && h.runId === run.id) void reload(run.id);
  });

  // Without live updates, poll while the agent is working.
  useEffect(() => {
    if (!working || !run || live === "live") return;
    const t = setInterval(() => void reload(run.id), POLL_MS);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [working, run?.id, live]);

  const act = (fn: () => Promise<ActionResult<AgentRun>>) =>
    start(async () => {
      setError(null);
      const res = await fn();
      if (res.ok) return show(res.data);
      setError(res.fieldErrors ? Object.values(res.fieldErrors)[0] ?? res.message : res.message);
      // Someone else moved it on (approved, cancelled, started another run): show the latest.
      if (res.code === "CONFLICT") {
        const other = res.fieldErrors?.runId ?? run?.id;
        if (other) await reload(other);
      }
    });

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const goalTooLong = goal.length > 300;

  return (
    <Card className="mb-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold text-strong">triage agent</h2>
        {run ? <Badge tone={STATUS_TONE[run.status] ?? "neutral"}>{STATUS_TEXT[run.status]}</Badge> : null}
        {run?.planner ? (
          <Badge tone={run.planner.mode === "model" ? "accent" : "neutral"}>{run.planner.mode === "model" ? "ai-planned" : "rule-based plan, no ai"}</Badge>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-muted">
        Plans fixes for overdue work: reassign, set realistic dates, or ask the owner about blockers. It only proposes; you choose what is applied.
      </p>

      <div aria-live="polite">
        {error ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        ) : null}

        {working ? <p className="mt-3 font-mono text-sm text-muted">{STATUS_TEXT[run.status]}…</p> : null}

        {run?.status === "awaiting_approval" ? (
          <form
            className="mt-3"
            onSubmit={(e) => {
              e.preventDefault();
              act(() => approveAction({ runId: run.id, version: run.version, actionIds: run.plan.filter((a) => selected.has(a.id)).map((a) => a.id) }));
            }}
          >
            <fieldset>
              <legend className="mb-2 text-sm text-strong">
                {run.facts ? `${run.facts.overdue} overdue task${run.facts.overdue === 1 ? "" : "s"} as of ${run.facts.today}. ` : null}
                Proposed changes — untick any you don&apos;t want:
              </legend>
              <ul className="space-y-2">
                {run.plan.map((a) => (
                  <li key={a.id}>
                    <label className="flex cursor-pointer items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-1" checked={selected.has(a.id)} onChange={() => toggle(a.id)} />
                      <span>
                        <span className="font-mono text-accent">{a.taskKey}</span> <span className="text-strong">{describe(a)}</span>
                        <span className="block text-xs text-muted">
                          {a.title} · why: {a.reason}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            {run.planner?.fallbackReason ? <p className="mt-2 text-xs text-warn">The AI planner was unavailable, so these come from fixed rules.</p> : null}
            {run.rejected.length ? (
              <p className="mt-2 text-xs text-muted">
                {run.rejected.length} suggestion{run.rejected.length === 1 ? " was" : "s were"} dropped because {run.rejected.length === 1 ? "it" : "they"} failed the safety checks.
              </p>
            ) : null}
            <p className="mt-2 text-xs text-muted">
              Changes are made as you and appear in the activity history. This plan expires {new Date(run.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="submit" variant="primary" loading={pending} loadingText="applying…" disabled={selected.size === 0}>
                apply {selected.size} selected
              </Button>
              <Button variant="ghost" disabled={pending} onClick={() => act(() => cancelAction({ runId: run.id, version: run.version }))}>
                discard plan
              </Button>
            </div>
          </form>
        ) : null}

        {run && TERMINAL.includes(run.status) ? <Outcome run={run} /> : null}
      </div>

      {!active ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!goalTooLong) act(() => startAction({ projectId, goal: goal.trim() || undefined }));
          }}
        >
          <label className="flex min-w-60 flex-1 flex-col gap-1 text-xs text-muted">
            goal (optional)
            <input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="e.g. get the beta back on track"
              aria-invalid={goalTooLong}
              className="border border-line bg-bg px-2 py-1.5 text-sm text-text"
            />
          </label>
          <Button type="submit" variant="secondary" loading={pending} loadingText="starting…" disabled={goalTooLong}>
            plan fixes for overdue work
          </Button>
          {goalTooLong ? <p className="w-full text-xs text-danger">Keep the goal under 300 characters.</p> : null}
        </form>
      ) : null}
    </Card>
  );
}

function Outcome({ run }: { run: AgentRun }) {
  return (
    <div className="mt-3 space-y-2 text-sm">
      {run.summary ? <p className="text-strong">{run.summary}</p> : null}
      {run.escalation ? <p className="text-warn">{run.escalation}</p> : null}
      {run.results.length ? (
        <ul className="space-y-1">
          {run.results.map((r) => (
            <li key={r.actionId} className="flex gap-2">
              <Badge tone={r.status === "done" ? "ok" : r.status === "skipped" ? "warn" : "danger"}>{r.status}</Badge>
              <span>{r.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {run.status === "expired" ? <p className="text-muted">Nobody approved this plan in time. Start a new run for a fresh one.</p> : null}
    </div>
  );
}
