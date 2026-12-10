"use client";

import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/action-result";
import type { AssistantNote, AssistantSource } from "./types";
import { askAssistant, splitCitations } from "./stream";

type Feedback = { rating: "up" | "down"; correction: string | null };
type FeedbackAction = (input: { answerId: string; rating: "up" | "down"; correction?: string | null }) => Promise<ActionResult<Feedback>>;
type Decision = { status: string; summary: string; result: { taskId?: string; key?: string } | null };
type DecisionAction = (input: { actionId: string; decision: "confirm" | "reject" }) => Promise<ActionResult<Decision>>;
/** A change the assistant proposed; nothing happens until the person confirms. */
type Proposal = { actionId: string; summary: string; expiresAt: string; state: "pending" | "confirmed" | "rejected"; createdKey?: string };

export type Turn =
  | { id: string; role: "user"; content: string }
  | {
      id: string;
      role: "assistant";
      content: string;
      status: "streaming" | "done" | "error" | "cancelled";
      error?: string;
      answerId?: string;
      sources?: AssistantSource[];
      notes?: AssistantNote[];
      feedback?: Feedback;
      proposal?: Proposal;
      /** Safety notices from the server: what was removed or refused. */
      redacted?: string[];
      blockedActions?: number;
    };

const QUESTION_MAX = 1000;
const HISTORY_TURNS = 11;
const SUGGESTIONS = ["What's overdue?", "Who has the most open work?", "What are the main risks?", "Summarize this project"];

type Props = {
  projectId: string;
  projectName: string;
  storageKey: string;
  modelLabel: string;
  feedbackAction: FeedbackAction;
  decisionAction: DecisionAction;
  /** Called after a confirmed change, so the page can show it. */
  onChanged?: () => void;
  fetchImpl?: typeof fetch;
};

/** Conversation with the assistant about one project. */
export function AssistantPanel({ projectId, projectName, storageKey, modelLabel, feedbackAction, decisionAction, onChanged, fetchImpl }: Props) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const streaming = turns.some((t) => t.role === "assistant" && t.status === "streaming");

  // History survives reloads within this browser tab, per user and project.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) setTurns((JSON.parse(saved) as Turn[]).map((t) => (t.role === "assistant" && t.status === "streaming" ? { ...t, status: "cancelled" } : t)));
    } catch {
      /* ignore unreadable history */
    }
  }, [storageKey]);
  useEffect(() => {
    if (!streaming) sessionStorage.setItem(storageKey, JSON.stringify(turns));
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [turns, streaming, storageKey]);
  useEffect(() => () => controllerRef.current?.abort(), []);

  const update = useCallback((id: string, patch: (t: Extract<Turn, { role: "assistant" }>) => Partial<Turn>) => {
    setTurns((all) => all.map((t) => (t.id === id && t.role === "assistant" ? ({ ...t, ...patch(t) } as Turn) : t)));
  }, []);

  async function ask(text: string) {
    const q = text.trim();
    if (!q) return setInputError("Type a question first.");
    if (q.length > QUESTION_MAX) return setInputError(`Questions can be at most ${QUESTION_MAX} characters.`);
    setInputError(null);
    setQuestion("");

    // Earlier answers go back as context; a user's correction replaces the original answer.
    const history = turns
      .filter((t) => t.role === "user" || t.status === "done")
      .map((t) => ({ role: t.role, content: t.role === "assistant" ? (t.feedback?.correction ?? t.content) : t.content }))
      .slice(-HISTORY_TURNS);
    const userTurn: Turn = { id: crypto.randomUUID(), role: "user", content: q };
    const answerId = crypto.randomUUID();
    setTurns((all) => [...all, userTurn, { id: answerId, role: "assistant", content: "", status: "streaming" }]);

    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      for await (const event of askAssistant({ projectId, messages: [...history, { role: "user", content: q }] }, controller.signal, fetchImpl)) {
        if (event.type === "meta") update(answerId, () => ({ answerId: event.answerId, sources: event.sources, notes: event.notes ?? [] }));
        else if (event.type === "delta") update(answerId, (t) => ({ content: t.content + event.text }));
        else if (event.type === "proposal")
          update(answerId, () => ({ proposal: { actionId: event.actionId, summary: event.summary, expiresAt: event.expiresAt, state: "pending" } }));
        else if (event.type === "done") update(answerId, () => ({ status: "done", redacted: event.redacted ?? [], blockedActions: event.blockedActions ?? 0 }));
        else update(answerId, () => ({ status: "error", error: event.message }));
      }
      if (controller.signal.aborted) update(answerId, () => ({ status: "cancelled" }));
      else update(answerId, (t) => (t.status === "streaming" ? { status: t.content ? "done" : "error", error: t.content ? undefined : "No answer came back. Try again." } : {}));
    } catch (err) {
      update(answerId, () => ({ status: "error", error: err instanceof Error ? err.message : "Something went wrong." }));
    } finally {
      controllerRef.current = null;
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!streaming) void ask(question);
  }

  function clear() {
    setTurns([]);
    sessionStorage.removeItem(storageKey);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={logRef} role="log" aria-live="polite" aria-label="Conversation" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {turns.length === 0 ? (
          <div className="text-muted">
            <p className="mb-3">Ask about tasks, deadlines and workload in {projectName}. Answers cite the tasks they use.</p>
            <ul className="flex flex-wrap gap-2" aria-label="Suggested questions">
              {SUGGESTIONS.map((s) => (
                <li key={s}>
                  <button type="button" onClick={() => void ask(s)} className="border border-line px-2 py-1 text-xs hover:border-accent hover:text-accent">
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {turns.map((t) =>
          t.role === "user" ? (
            <div key={t.id} className="ml-8 border border-line bg-surface-2 p-3">
              <p className="sr-only">You asked:</p>
              <p className="whitespace-pre-wrap text-strong">{t.content}</p>
            </div>
          ) : (
            <AnswerView
              key={t.id}
              turn={t}
              feedbackAction={feedbackAction}
              onFeedback={(f) => update(t.id, () => ({ feedback: f }))}
              decisionAction={decisionAction}
              onDecided={(p) => {
                update(t.id, () => ({ proposal: p }));
                if (p.state === "confirmed") onChanged?.();
              }}
            />
          ),
        )}
      </div>

      <form onSubmit={onSubmit} className="border-t border-line p-3" aria-label="Ask the assistant">
        <label htmlFor={inputId} className="mb-1 block text-xs font-semibold text-strong">
          Your question
        </label>
        <textarea
          id={inputId}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!streaming) void ask(question);
            }
          }}
          rows={2}
          maxLength={QUESTION_MAX + 200}
          aria-invalid={inputError ? true : undefined}
          aria-describedby={inputError ? `${inputId}-error` : `${inputId}-hint`}
          className="w-full resize-none border border-line bg-bg px-2.5 py-2 text-strong focus:border-accent focus:outline-none"
          placeholder="e.g. What's blocking the beta launch?"
        />
        {inputError ? (
          <p id={`${inputId}-error`} role="alert" className="mt-1 text-xs text-danger">
            {inputError}
          </p>
        ) : (
          <p id={`${inputId}-hint`} className="mt-1 text-[11px] text-muted">
            {modelLabel} · answers can be wrong; check the cited tasks
          </p>
        )}
        <div className="mt-2 flex gap-2">
          {streaming ? (
            <Button variant="danger" onClick={() => controllerRef.current?.abort()}>
              stop
            </Button>
          ) : (
            <Button type="submit" variant="primary">
              ask
            </Button>
          )}
          <Button variant="ghost" onClick={clear} disabled={streaming || turns.length === 0} className="ml-auto">
            clear history
          </Button>
        </div>
      </form>
    </div>
  );
}

function AnswerView({
  turn,
  feedbackAction,
  onFeedback,
  decisionAction,
  onDecided,
}: {
  turn: Extract<Turn, { role: "assistant" }>;
  feedbackAction: FeedbackAction;
  onFeedback: (f: Feedback) => void;
  decisionAction: DecisionAction;
  onDecided: (p: Proposal) => void;
}) {
  const sources = turn.sources ?? [];
  const byKey = new Map(sources.map((s) => [s.key, s]));
  const cited = [...new Set(splitCitations(turn.content).flatMap((p) => (p.kind === "cite" && byKey.has(p.key) ? [p.key] : [])))];

  return (
    <div className="border border-line p-3" aria-busy={turn.status === "streaming" || undefined}>
      <p className="sr-only">Assistant answered:</p>
      {turn.content ? (
        <p className="whitespace-pre-wrap">
          {splitCitations(turn.content).map((p, i) =>
            p.kind === "text" ? (
              p.value
            ) : byKey.has(p.key) ? (
              <a key={i} href={`#task-${p.key}`} className="font-mono text-accent underline-offset-2 hover:underline">
                [{p.key}]
              </a>
            ) : (
              // A key the model made up: shown, but not linked.
              <span key={i} className="font-mono text-muted" title="Not a task in this project">
                [{p.key}]
              </span>
            ),
          )}
        </p>
      ) : turn.status === "streaming" ? (
        <p className="text-muted">thinking…</p>
      ) : null}

      {turn.status === "error" ? (
        <p role="alert" className="mt-2 text-danger">
          {turn.error}
        </p>
      ) : null}

      {turn.proposal ? <ProposalCard proposal={turn.proposal} action={decisionAction} onDecided={onDecided} /> : null}

      {turn.status === "done" && (turn.redacted?.length || turn.blockedActions) ? (
        <p className="mt-2 text-xs text-muted">
          {turn.redacted?.length ? "Links or personal details were removed from this answer. " : ""}
          {turn.blockedActions ? "The assistant tried an action it isn't allowed to take; it was blocked." : ""}
        </p>
      ) : null}
      {turn.status === "cancelled" ? <p className="mt-2 text-xs text-muted">stopped</p> : null}

      {turn.status === "done" && sources.length ? (
        <details className="mt-3 text-xs text-muted">
          <summary className="cursor-pointer">
            based on {sources.length} tasks in this project{cited.length ? ` · cites ${cited.length}` : ""}
          </summary>
          <ul className="mt-2 space-y-1">
            {(cited.length ? cited.map((k) => byKey.get(k)!) : sources).map((s) => (
              <li key={s.key}>
                <span className="font-mono text-strong">{s.key}</span> {s.title} · {s.status.replace("_", " ")}
                {s.overdue ? " · overdue" : ""}
              </li>
            ))}
          </ul>
          {turn.notes?.length ? (
            <p className="mt-2">
              also read{" "}
              {turn.notes
                .map((n) => `${n.sourceType === "comment" ? "a comment on" : n.sourceType === "project" ? "the project brief" : "the description of"}${n.sourceType === "project" ? "" : ` ${n.ref}`}`)
                .filter((v, i, all) => all.indexOf(v) === i)
                .join(", ")}
            </p>
          ) : null}
        </details>
      ) : null}

      {turn.status === "done" && turn.answerId ? (
        <FeedbackControls answerId={turn.answerId} feedback={turn.feedback} action={feedbackAction} onSaved={onFeedback} />
      ) : null}
    </div>
  );
}

function FeedbackControls({
  answerId,
  feedback,
  action,
  onSaved,
}: {
  answerId: string;
  feedback?: Feedback;
  action: FeedbackAction;
  onSaved: (f: Feedback) => void;
}) {
  const [correcting, setCorrecting] = useState(false);
  const [draft, setDraft] = useState(feedback?.correction ?? "");
  const correctionId = useId();
  const mutation = useMutation({
    mutationFn: action,
    onSuccess: (result) => {
      if (result.ok) {
        onSaved(result.data);
        setCorrecting(false);
      }
    },
  });
  const result = mutation.data;
  const error = mutation.isError ? "Couldn't save your feedback. Try again." : result && !result.ok ? result.message : null;

  const rate = (rating: "up" | "down") => mutation.mutate({ answerId, rating, correction: feedback?.correction ?? null });

  return (
    <div className="mt-3 border-t border-line pt-2 text-xs">
      {feedback?.correction ? (
        <div className="mb-2 border-l-2 border-accent pl-2">
          <p className="font-semibold text-strong">Your correction</p>
          <p className="whitespace-pre-wrap">{feedback.correction}</p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-muted">
        <span>was this helpful?</span>
        <FeedbackButton pressed={feedback?.rating === "up"} onClick={() => rate("up")} disabled={mutation.isPending}>
          yes
        </FeedbackButton>
        <FeedbackButton pressed={feedback?.rating === "down"} onClick={() => rate("down")} disabled={mutation.isPending}>
          no
        </FeedbackButton>
        <button type="button" className="ml-auto underline-offset-2 hover:text-accent hover:underline" onClick={() => setCorrecting((v) => !v)}>
          {feedback?.correction ? "edit correction" : "correct this answer"}
        </button>
      </div>
      {correcting ? (
        <form
          className="mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate({ answerId, rating: "down", correction: draft });
          }}
        >
          <label htmlFor={correctionId} className="mb-1 block font-semibold text-strong">
            What should the answer say?
          </label>
          <textarea
            id={correctionId}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            className="w-full border border-line bg-bg px-2 py-1.5 text-strong focus:border-accent focus:outline-none"
          />
          <Button type="submit" variant="secondary" className="mt-1" loading={mutation.isPending} loadingText="saving…">
            save correction
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FeedbackButton({ pressed, children, ...rest }: { pressed: boolean; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={`border px-2 py-0.5 ${pressed ? "border-accent bg-accent-soft text-accent" : "border-line hover:border-accent"}`}
      {...rest}
    >
      {children}
    </button>
  );
}

function ProposalCard({ proposal, action, onDecided }: { proposal: Proposal; action: DecisionAction; onDecided: (p: Proposal) => void }) {
  const [error, setError] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: async (decision: "confirm" | "reject") => {
      const res = await action({ actionId: proposal.actionId, decision });
      if (!res.ok) throw new Error(res.message);
      return res.data;
    },
    onSuccess: (data, decision) => {
      setError(null);
      onDecided({ ...proposal, state: decision === "confirm" ? "confirmed" : "rejected", createdKey: data.result?.key });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "That didn't work. Try again."),
  });

  return (
    <section aria-label="Proposed change" className="mt-3 rounded-ws border border-accent/50 bg-surface-2 p-3 text-sm">
      <p className="font-mono text-[11px] uppercase tracking-wide text-accent">proposed change · needs your confirmation</p>
      <p className="mt-1 text-strong">{proposal.summary}</p>
      {proposal.state === "pending" ? (
        <div className="mt-2 flex gap-2">
          <Button variant="primary" loading={decide.isPending && decide.variables === "confirm"} loadingText="creating…" disabled={decide.isPending} onClick={() => decide.mutate("confirm")}>
            Create task
          </Button>
          <Button variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate("reject")}>
            Dismiss
          </Button>
        </div>
      ) : proposal.state === "confirmed" ? (
        <p role="status" className="mt-2 text-xs text-muted">
          Created{" "}
          {proposal.createdKey ? (
            <a href={`#task-${proposal.createdKey}`} className="font-mono text-accent">
              {proposal.createdKey}
            </a>
          ) : (
            "the task"
          )}
          .
        </p>
      ) : (
        <p role="status" className="mt-2 text-xs text-muted">
          Dismissed. Nothing was changed.
        </p>
      )}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
