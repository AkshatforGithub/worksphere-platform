"use client";

import { useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/feedback";
import { FormAlert, SelectField, TextField } from "@/components/ui/form-field";
import type { ActionResult } from "@/lib/action-result";
import { workflowRuleSchema, type WorkflowRuleInput } from "@/lib/schemas";
import { describeRule, NOTIFY_TARGETS, STATUS_LABELS, TARGET_LABELS, TRIGGER_LABELS, WORKFLOW_TRIGGERS, type WorkflowRule, type WorkflowRun } from "./types";

type Person = { id: string; name: string; role: string };

type Props = {
  projectId: string;
  initial: WorkflowRule[];
  /** People an "assign" rule may name (auditors are left out by the page). */
  people: Person[];
  /** Owners and project managers; the API enforces it either way. */
  canManage: boolean;
  createAction: (input: { projectId: string; values: WorkflowRuleInput }) => Promise<ActionResult<WorkflowRule>>;
  setEnabledAction: (input: { ruleId: string; version: number; enabled: boolean }) => Promise<ActionResult<WorkflowRule>>;
  deleteAction: (input: { ruleId: string }) => Promise<ActionResult<{ ruleId: string }>>;
  runsAction: (input: { ruleId: string }) => Promise<ActionResult<WorkflowRun[]>>;
};

const EMPTY: WorkflowRuleInput = { name: "", trigger: "task.status_changed", status: "", priority: "", actionType: "notify", target: "assignee", message: "", setPriority: "high", userId: "" };
const when = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace("T", " ");

const options = <T extends string>(values: readonly T[], label: (v: T) => string) => values.map((value) => ({ value, label: label(value) }));
const STATUS_OPTIONS = [{ value: "", label: "any status" }, ...options(["todo", "in_progress", "review", "done"] as const, (s) => STATUS_LABELS[s])];
const PRIORITY_OPTIONS = [{ value: "", label: "any priority" }, ...options(["low", "medium", "high"] as const, (p) => p)];

/**
 * A project's workflow rules: "when X happens (and the task matches), do Y".
 * Rules run in the background after each change, as the person who wrote them.
 */
export function RulesPanel({ projectId, initial, people, canManage, createAction, setEnabledAction, deleteAction, runsAction }: Props) {
  const [rules, setRules] = useState(initial);
  const [form, setForm] = useState<WorkflowRuleInput>(EMPTY);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [runs, setRuns] = useState<{ ruleId: string; items: WorkflowRun[] } | null>(null);
  const [pending, start] = useTransition();
  const names = Object.fromEntries(people.map((p) => [p.id, p.name]));

  const set = (field: keyof WorkflowRuleInput) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [field]: e.target.value }));
  const report = (res: ActionResult<unknown>) => {
    if (!res.ok) setError(res.message);
    return res.ok;
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    // Same schema as the server action, for instant feedback; the API still decides.
    const parsed = workflowRuleSchema.safeParse(form);
    if (!parsed.success) {
      setFieldErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setFieldErrors({});
    start(async () => {
      const res = await createAction({ projectId, values: form });
      if (!res.ok) {
        setFieldErrors(res.fieldErrors ?? {});
        setError(res.message);
        return;
      }
      setRules((r) => [...r, res.data]);
      setForm(EMPTY);
      setNotice(`Rule "${res.data.name}" saved. It runs on the next matching change.`);
    });
  };

  const toggle = (rule: WorkflowRule) =>
    start(async () => {
      setError(null);
      const res = await setEnabledAction({ ruleId: rule.id, version: rule.version, enabled: !rule.enabled });
      if (report(res) && res.ok) setRules((r) => r.map((x) => (x.id === rule.id ? res.data : x)));
    });

  const remove = (rule: WorkflowRule) =>
    start(async () => {
      setError(null);
      const res = await deleteAction({ ruleId: rule.id });
      if (report(res)) setRules((r) => r.filter((x) => x.id !== rule.id));
    });

  const showRuns = (rule: WorkflowRule) =>
    start(async () => {
      if (runs?.ruleId === rule.id) return setRuns(null);
      const res = await runsAction({ ruleId: rule.id });
      if (report(res) && res.ok) setRuns({ ruleId: rule.id, items: res.data });
    });

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
      <section aria-labelledby="rules-heading" className="flex flex-col gap-3">
        <h2 id="rules-heading" className="text-sm font-semibold">
          rules <span className="font-normal text-muted">{rules.length}</span>
        </h2>
        {rules.length === 0 ? (
          <EmptyState title="no rules yet">{canManage ? "Add one to automate routine follow-ups." : "Owners and project managers can add rules."}</EmptyState>
        ) : (
          <ul aria-label="Workflow rules" className="flex flex-col gap-3">
            {rules.map((rule) => (
              <li key={rule.id}>
                <Card>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 font-semibold text-strong">{rule.name}</p>
                    <Badge tone={rule.enabled ? "ok" : "neutral"}>{rule.enabled ? "on" : "paused"}</Badge>
                  </div>
                  <p className="mt-1 text-sm">{describeRule(rule, names)}</p>
                  <p className="mt-1 text-xs text-muted">
                    by {rule.createdByName} · applied {rule.runsApplied} {rule.runsApplied === 1 ? "time" : "times"}
                    {rule.lastRunAt ? ` · last run ${when(rule.lastRunAt)} UTC` : ""}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button variant="ghost" disabled={pending} aria-expanded={runs?.ruleId === rule.id} onClick={() => showRuns(rule)}>
                      history
                    </Button>
                    {canManage ? (
                      <>
                        <Button variant="ghost" disabled={pending} aria-label={`${rule.enabled ? "pause" : "resume"} ${rule.name}`} onClick={() => toggle(rule)}>
                          {rule.enabled ? "pause" : "resume"}
                        </Button>
                        <Button variant="ghost" disabled={pending} aria-label={`delete ${rule.name}`} onClick={() => remove(rule)}>
                          delete
                        </Button>
                      </>
                    ) : null}
                  </div>
                  {runs?.ruleId === rule.id ? (
                    runs.items.length === 0 ? (
                      <p className="mt-2 text-xs text-muted">Hasn&apos;t run yet.</p>
                    ) : (
                      <ul aria-label={`History of ${rule.name}`} className="mt-2 divide-y divide-line text-xs">
                        {runs.items.map((run) => (
                          <li key={run.id} className="flex flex-wrap items-center gap-2 py-1.5">
                            <Badge tone={run.outcome === "applied" ? "ok" : run.outcome === "failed" ? "danger" : "neutral"}>{run.outcome}</Badge>
                            <span className="min-w-0 flex-1">{run.detail}</span>
                            <time dateTime={run.createdAt} className="font-mono text-muted">{when(run.createdAt)}</time>
                          </li>
                        ))}
                      </ul>
                    )
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        )}
        <div aria-live="polite">
          {error ? <FormAlert tone="error">{error}</FormAlert> : null}
          {notice ? <FormAlert tone="success">{notice}</FormAlert> : null}
        </div>
      </section>

      {canManage ? (
        <Card className="self-start">
          <h2 className="mb-1 text-sm font-semibold">new rule</h2>
          <p className="mb-3 text-xs text-muted">Runs in the background after each matching change, as you. Changes a rule makes never trigger other rules.</p>
          <form onSubmit={submit} noValidate className="flex flex-col gap-3" aria-label="New workflow rule">
            <TextField label="Name" required value={form.name} onChange={set("name")} error={fieldErrors.name} maxLength={80} />
            <SelectField label="When" required value={form.trigger} onChange={set("trigger")} error={fieldErrors.trigger} options={options(WORKFLOW_TRIGGERS, (t) => TRIGGER_LABELS[t])} />
            <div className="grid grid-cols-2 gap-2">
              <SelectField label="If status is" value={form.status} onChange={set("status")} options={STATUS_OPTIONS} />
              <SelectField label="If priority is" value={form.priority} onChange={set("priority")} options={PRIORITY_OPTIONS} />
            </div>
            <SelectField
              label="Then"
              required
              value={form.actionType}
              onChange={set("actionType")}
              options={[
                { value: "notify", label: "notify someone" },
                { value: "set_priority", label: "set the priority" },
                { value: "assign", label: "assign the task" },
              ]}
            />
            {form.actionType === "notify" ? (
              <>
                <SelectField label="Who" value={form.target} onChange={set("target")} options={options(NOTIFY_TARGETS, (t) => TARGET_LABELS[t])} />
                <TextField label="Message" hint="Optional. Shown in the notification." value={form.message} onChange={set("message")} error={fieldErrors.message} maxLength={140} />
              </>
            ) : form.actionType === "set_priority" ? (
              <SelectField label="Priority" value={form.setPriority} onChange={set("setPriority")} options={options(["low", "medium", "high"] as const, (p) => p)} />
            ) : (
              <SelectField
                label="Assign to"
                required
                value={form.userId}
                onChange={set("userId")}
                error={fieldErrors.userId}
                options={[{ value: "", label: "choose a person" }, ...people.map((p) => ({ value: p.id, label: p.name }))]}
              />
            )}
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? "saving…" : "save rule"}
            </Button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
