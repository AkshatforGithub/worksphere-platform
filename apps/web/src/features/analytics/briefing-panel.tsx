"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/action-result";
import type { Briefing } from "./types";

type Props = {
  projectId: string;
  briefingAction: (input: { projectId: string; focus?: string }) => Promise<ActionResult<Briefing>>;
};

const MODE_LABEL: Record<Briefing["mode"], string> = { model: "ai-generated", fallback_model: "ai-generated (backup model)", rules: "computed, no ai" };
const SEVERITY_TONE = { high: "danger", medium: "warn", low: "neutral" } as const;

/** Asks for a briefing on demand: it costs a model call, so it never runs on page load. */
export function BriefingPanel({ projectId, briefingAction }: Props) {
  const [focus, setFocus] = useState("");
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const tooLong = focus.length > 300;

  const ask = () =>
    start(async () => {
      setError(null);
      const res = await briefingAction({ projectId, focus: focus.trim() || undefined });
      if (res.ok) setBriefing(res.data);
      else setError(res.fieldErrors?.focus ?? res.message);
    });

  return (
    <div className="mt-4 border-t border-line pt-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!tooLong) ask();
        }}
      >
        <label className="flex min-w-60 flex-1 flex-col gap-1 text-xs text-muted">
          briefing focus (optional)
          <input
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder="e.g. what could delay the beta?"
            aria-invalid={tooLong}
            aria-describedby={tooLong ? "focus-error" : undefined}
            className="border border-line bg-bg px-2 py-1.5 text-sm text-text"
          />
        </label>
        <Button type="submit" variant="secondary" disabled={pending || tooLong}>
          {pending ? "preparing…" : "risk briefing"}
        </Button>
      </form>
      {tooLong ? (
        <p id="focus-error" className="mt-1 text-xs text-danger">
          Keep the focus under 300 characters.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {briefing ? <BriefingView briefing={briefing} /> : null}
    </div>
  );
}

export function BriefingView({ briefing: b }: { briefing: Briefing }) {
  return (
    <section aria-label="Risk briefing" aria-live="polite" className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={b.generated ? "accent" : "neutral"}>{MODE_LABEL[b.mode]}</Badge>
        <Badge tone={b.confidence.level === "high" ? "ok" : b.confidence.level === "medium" ? "warn" : "danger"}>confidence {b.confidence.level}</Badge>
        {b.model ? <span className="font-mono text-xs text-muted">{b.model}</span> : null}
      </div>
      <p className="text-strong">{b.summary}</p>
      {b.risks.length ? (
        <div>
          <h3 className="mb-1 text-xs font-semibold uppercase text-muted">risks</h3>
          <ul className="space-y-1.5">
            {b.risks.map((r, i) => (
              <li key={i} className="text-sm">
                <Badge tone={SEVERITY_TONE[r.severity]}>{r.severity}</Badge> <span className="text-strong">{r.title}</span>
                {r.detail ? <span className="text-muted"> — {r.detail}</span> : null} <Refs refs={r.evidence} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {b.suggestions.length ? (
        <div>
          <h3 className="mb-1 text-xs font-semibold uppercase text-muted">suggestions</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {b.suggestions.map((s, i) => (
              <li key={i}>
                {s.text} <Refs refs={s.evidence} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-xs text-muted">
        {b.notice} {b.generated ? `Confidence: ${b.confidence.why}.` : null}
        {b.degradedReason ? ` (${b.degradedReason.replaceAll("_", " ")})` : null}
      </p>
    </section>
  );
}

function Refs({ refs }: { refs: string[] }) {
  if (!refs.length) return null;
  return <span className="font-mono text-xs text-accent">[{refs.join(", ")}]</span>;
}
