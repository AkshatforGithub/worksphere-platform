/**
 * The triage agent: a bounded state machine, run by the worker.
 *
 *   queued ─► gathering ─► planning ─┬─► awaiting_approval ─(person approves)─► executing ─► completed
 *                 │            ▲     │                     └─(cancel / expiry)─► cancelled / expired
 *                 │            └─────┘ invalid actions: re-plan with feedback, at most AGENT_PLAN_ATTEMPTS times
 *                 └─ nothing overdue ─► completed      no safe action left ─► escalated
 *                                                     conflicts while executing ─► escalated
 *
 * Every node ends with a checkpoint (status + typed state, version-checked), so
 * a crash or restart resumes from the last finished node. Only one worker may
 * advance a run at a time (Postgres advisory lock). Actions run as the person
 * who approved them, through the normal services (same permission checks,
 * activity history and notifications as a manual edit), and each one has an
 * idempotency key so repeating it after a crash changes nothing twice.
 */
import { sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { createHash } from "node:crypto";
import type { Config } from "../../config.js";
import type { Db } from "../../db/client.js";
import { providerFromConfig, type ChatProvider } from "../../ai/providers.js";
import type { AnalyticsClient } from "../../lib/analytics-client.js";
import { AppError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import type { Logger } from "../../lib/logger.js";
import { can, type Role } from "../../lib/permissions.js";
import { publish, userChannel } from "../../realtime/hub.js";
import type { Queues } from "../../jobs/queues.js";
import type { Ctx, OrgUser } from "../../types.js";
import { addComment } from "../comments/service.js";
import { updateTask } from "../tasks/service.js";
import { ModelPlanner, RulesPlanner, type Planner } from "./planner.js";
import { TERMINAL, type Facts, type ProposedAction, type RunStatus, type StepResult, type TriageState } from "./types.js";
import { validatePlan } from "./validate.js";

export type AgentDeps = {
  db: Db;
  /** For the per-run advisory lock, which must stay on one connection. */
  pool: Pool;
  config: Config;
  logger: Logger;
  queues: Pick<Queues, "agents">;
  publisher?: Redis;
  analytics: AnalyticsClient;
  /** Overridable in tests. By default: the model planner when a model is configured, else rules. */
  planner?: Planner;
  createChatProvider?: () => ChatProvider;
  now?: () => Date;
};

export type RunRow = {
  id: string;
  org_id: string;
  project_id: string;
  user_id: string;
  kind: string;
  status: RunStatus;
  goal: string;
  state: TriageState;
  iterations: number;
  error: string | null;
  approved_by: string | null;
  expires_at: Date;
  version: number;
};

const MAX_HOPS = 10;

class LostRace extends Error {}

export async function loadRun(db: Db, runId: string): Promise<RunRow | null> {
  const { rows } = await db.execute<RunRow>(sql`
    select id, org_id, project_id, user_id, kind, status, goal, state, iterations, error, approved_by, expires_at, version
      from agent_runs where id = ${runId}`);
  const run = rows[0];
  // Raw queries return timestamps as text; callers compare it as a date.
  return run ? { ...run, expires_at: new Date(run.expires_at) } : null;
}

/** Saves the next status and state only if nobody else advanced the run meanwhile. */
async function checkpoint(deps: AgentDeps, run: RunRow, next: { status: RunStatus; state?: TriageState; iterations?: number; error?: string | null }) {
  const state = next.state ?? run.state;
  const { rows } = await deps.db.execute<{ version: number }>(sql`
    update agent_runs set status = ${next.status}, state = ${JSON.stringify(state)}::jsonb,
           iterations = ${next.iterations ?? run.iterations}, error = ${next.error === undefined ? run.error : next.error},
           version = version + 1, updated_at = now()
     where id = ${run.id} and version = ${run.version}
     returning version`);
  if (!rows[0]) throw new LostRace();
  Object.assign(run, { status: next.status, state, iterations: next.iterations ?? run.iterations, version: rows[0].version });
  if (next.error !== undefined) run.error = next.error;
  if (deps.publisher) await publish(deps.publisher, userChannel(run.user_id), { type: "agent.run", runId: run.id, status: next.status }).catch(() => undefined);
  deps.logger.info({ runId: run.id, status: next.status }, "agent run advanced");
}

function plannerFor(deps: AgentDeps): Planner {
  if (deps.planner) return deps.planner;
  if (deps.config.AI_PROVIDER !== "openai-compatible") return new RulesPlanner();
  return new ModelPlanner(deps.createChatProvider?.() ?? providerFromConfig(deps.config), deps.config.AI_MAX_OUTPUT_TOKENS);
}

/** Read-only tools: the overdue tasks, the team, and who has capacity. */
export async function gather(deps: AgentDeps, run: RunRow, today: string): Promise<Facts> {
  const { rows: overdue } = await deps.db.execute<{
    id: string; key: string; title: string; status: string; priority: string; assignee_id: string | null; assignee_name: string | null; due_date: string; days: number; version: number;
  }>(sql`
    select t.id, p.key || '-' || t.number as key, t.title, t.status, t.priority, t.assignee_id, u.name as assignee_name,
           t.due_date::text as due_date, (${today}::date - t.due_date) as days, t.version
      from tasks t join projects p on p.id = t.project_id and p.org_id = t.org_id
      left join users u on u.id = t.assignee_id
     where t.org_id = ${run.org_id} and t.project_id = ${run.project_id} and t.status <> 'done' and t.due_date < ${today}::date
     order by t.due_date, t.number limit 25`);
  // Auditors are read-only and can't take tasks, so they are never candidates.
  const { rows: members } = await deps.db.execute<{ id: string; name: string; role: string }>(sql`
    select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id
     where m.org_id = ${run.org_id} and m.role <> 'auditor' order by u.name`);

  let workload: Facts["workload"] = [];
  let workloadSource: Facts["workloadSource"] = "database";
  if (deps.analytics.enabled) {
    try {
      const w = await deps.analytics.call<{ people: { userId: string; name: string; open: number; overdue: number }[] }>({
        method: "GET",
        path: "/v1/workload",
        user: { id: run.user_id, orgId: run.org_id, role: "project_manager" },
        requestId: `agent-${run.id}`,
        query: { asOf: today },
      });
      workload = w.people.map(({ userId, name, open, overdue }) => ({ userId, name, open, overdue }));
      workloadSource = "analytics";
    } catch (err) {
      deps.logger.warn({ runId: run.id, err: (err as Error).message }, "workload from analytics failed; using the database");
    }
  }
  if (workloadSource === "database") {
    const { rows } = await deps.db.execute<{ user_id: string; name: string; open: number; overdue: number }>(sql`
      select m.user_id, u.name, count(t.id)::int as open, count(t.id) filter (where t.due_date < ${today}::date)::int as overdue
        from memberships m join users u on u.id = m.user_id
        left join tasks t on t.assignee_id = m.user_id and t.org_id = m.org_id and t.status <> 'done'
       where m.org_id = ${run.org_id} and m.role <> 'auditor' group by m.user_id, u.name`);
    workload = rows.map((r) => ({ userId: r.user_id, name: r.name, open: r.open, overdue: r.overdue }));
  }
  return {
    today,
    overdue: overdue.map((t) => ({
      id: t.id, key: t.key, title: t.title, status: t.status, priority: t.priority, assigneeId: t.assignee_id,
      assigneeName: t.assignee_name, dueDate: t.due_date, daysOverdue: Number(t.days), version: t.version,
    })),
    members,
    workload,
    workloadSource,
  };
}

async function plan(deps: AgentDeps, run: RunRow): Promise<void> {
  const facts = run.state.facts!;
  const feedback = run.state.planner?.feedback ?? [];
  const attempts = run.iterations + 1;
  const planner = plannerFor(deps);
  let output;
  let mode = planner.mode;
  let fallbackReason: string | undefined;
  try {
    output = await planner.plan(
      { projectName: run.project_id, goal: run.goal, facts, feedback, maxActions: deps.config.AGENT_MAX_ACTIONS },
      AbortSignal.timeout(deps.config.AI_TIMEOUT_MS),
    );
  } catch (err) {
    // A model outage must not strand the run: plan with the rules instead, and say so.
    fallbackReason = `model planner failed: ${(err as Error).message.slice(0, 120)}`;
    deps.logger.warn({ runId: run.id, err: (err as Error).message }, "planner failed; using rules");
    output = await new RulesPlanner().plan({ projectName: run.project_id, goal: run.goal, facts, feedback, maxActions: deps.config.AGENT_MAX_ACTIONS });
    mode = "rules";
  }
  const { valid, rejected } = validatePlan(output.actions, facts, deps.config.AGENT_MAX_ACTIONS);
  const plannerState = { mode, model: output.model, attempts, fallbackReason, feedback: rejected.map((r) => `action ${r.index + 1}: ${r.reason}`) };
  const state = { ...run.state, plan: valid, rejected, planner: plannerState };

  if (rejected.length && attempts < deps.config.AGENT_PLAN_ATTEMPTS) {
    await checkpoint(deps, run, { status: "planning", state, iterations: attempts });
  } else if (valid.length === 0) {
    const why = rejected.length ? rejected.map((r) => r.reason).slice(0, 3).join("; ") : "the planner proposed nothing";
    await checkpoint(deps, run, { status: "escalated", state: { ...state, escalation: `No safe action could be planned (${why}). A person should look at the overdue work.` }, iterations: attempts });
  } else {
    await checkpoint(deps, run, { status: "awaiting_approval", state, iterations: attempts });
  }
}

/** The approver, re-checked at execution time: still a member, still allowed. */
async function approverCtx(deps: AgentDeps, run: RunRow): Promise<Ctx | null> {
  if (!run.approved_by) return null;
  const { rows } = await deps.db.execute<{ id: string; name: string; email: string; role: Role; org_name: string }>(sql`
    select u.id, u.name, u.email, m.role, o.name as org_name from memberships m
      join users u on u.id = m.user_id join organizations o on o.id = m.org_id
     where m.org_id = ${run.org_id} and m.user_id = ${run.approved_by}`);
  const r = rows[0];
  if (!r || !can(r.role, "agent:run")) return null;
  const user = { id: r.id, name: r.name, email: r.email, role: r.role, orgId: run.org_id, orgName: r.org_name } as OrgUser;
  return { db: deps.db, user, requestId: `agent-${run.id}` };
}

const commentIdFor = (runId: string, actionId: string) => `cmt_ag_${createHash("sha256").update(`${runId}:${actionId}`).digest("hex").slice(0, 20)}`;

/** Runs one approved action once. Returns what happened; never throws for expected outcomes. */
async function executeAction(deps: AgentDeps, run: RunRow, ctx: Ctx, action: ProposedAction, seq: number, expectedVersion: number): Promise<StepResult> {
  const key = `${run.id}:${action.id}`;
  const { rows: claimed } = await deps.db.execute<{ id: string }>(sql`
    insert into agent_steps (id, run_id, org_id, seq, node, tool, status, idempotency_key, input)
    values (${newId("stp")}, ${run.id}, ${run.org_id}, ${seq}, 'executing', ${action.type}, 'running', ${key}, ${JSON.stringify(action)}::jsonb)
    on conflict (idempotency_key) do nothing returning id`);
  if (!claimed[0]) {
    const { rows } = await deps.db.execute<{ status: string; output: StepResult | null }>(sql`select status, output from agent_steps where idempotency_key = ${key}`);
    if (rows[0] && rows[0].status !== "running" && rows[0].output) return rows[0].output; // finished before a restart
  }

  const finish = async (result: StepResult) => {
    const status = result.status === "done" ? "done" : result.status === "skipped" ? "skipped" : "failed";
    await deps.db.execute(sql`update agent_steps set status = ${status}, output = ${JSON.stringify(result)}::jsonb, error = ${result.status === "failed" ? result.detail : null}, finished_at = now()
                               where idempotency_key = ${key}`);
    return result;
  };

  try {
    const { rows } = await deps.db.execute<{ version: number; assignee_id: string | null; due_date: string | null; status: string }>(
      sql`select version, assignee_id, due_date::text, status from tasks where id = ${action.taskId} and org_id = ${run.org_id}`,
    );
    const task = rows[0];
    if (!task) return finish({ actionId: action.id, status: "skipped", detail: `${action.taskKey} no longer exists` });

    if (action.type === "comment") {
      const id = commentIdFor(run.id, action.id);
      const { rows: existing } = await deps.db.execute(sql`select 1 from comments where id = ${id}`);
      if (!existing.length) await addComment(ctx, action.taskId, action.body, { id });
      return finish({ actionId: action.id, status: "done", detail: `commented on ${action.taskKey}` });
    }

    // Already in the wanted state (e.g. we applied it, then crashed before recording): nothing to do.
    if (action.type === "reassign" && task.assignee_id === action.toUserId) return finish({ actionId: action.id, status: "done", detail: `${action.taskKey} is assigned to ${action.toName}`, taskVersion: task.version });
    if (action.type === "set_due_date" && task.due_date === action.dueDate) return finish({ actionId: action.id, status: "done", detail: `${action.taskKey} is due ${action.dueDate}`, taskVersion: task.version });
    if (task.status === "done") return finish({ actionId: action.id, status: "skipped", detail: `${action.taskKey} was finished meanwhile` });
    // Someone edited the task after the plan was made: don't overwrite their change.
    // (`expectedVersion` already counts this run's own earlier edits to the same task.)
    if (task.version !== expectedVersion) return finish({ actionId: action.id, status: "skipped", detail: `${action.taskKey} changed after the plan was made; left as is` });

    const change = action.type === "reassign" ? { assigneeId: action.toUserId } : { dueDate: action.dueDate };
    const updated = await updateTask(ctx, action.taskId, { version: task.version, ...change });
    return finish({
      actionId: action.id,
      status: "done",
      taskVersion: updated.version,
      detail: action.type === "reassign" ? `${action.taskKey} reassigned to ${action.toName}` : `${action.taskKey} now due ${action.dueDate}`,
    });
  } catch (err) {
    if (err instanceof AppError && ["CONFLICT", "FORBIDDEN", "NOT_FOUND", "VALIDATION"].includes(err.code)) {
      return finish({ actionId: action.id, status: "skipped", detail: `${action.taskKey}: ${err.message}` });
    }
    throw err; // unexpected (database down...): the job retries and the step resumes
  }
}

async function execute(deps: AgentDeps, run: RunRow): Promise<void> {
  const ctx = await approverCtx(deps, run);
  if (!ctx) {
    await checkpoint(deps, run, { status: "escalated", state: { ...run.state, escalation: "The person who approved this run can no longer make these changes." } });
    return;
  }
  const approved = (run.state.plan ?? []).filter((a) => run.state.approvedIds?.includes(a.id));
  const results: StepResult[] = [];
  // Version each task should be at, after the edits this run has already made to it.
  const expected = new Map<string, number>();
  for (const [i, action] of approved.entries()) {
    const result = await executeAction(deps, run, ctx, action, i + 1, expected.get(action.taskId) ?? action.version);
    if (result.taskVersion !== undefined) expected.set(action.taskId, result.taskVersion);
    results.push(result);
  }
  const done = results.filter((r) => r.status === "done").length;
  const problems = results.filter((r) => r.status !== "done");
  const summary = `${done} of ${approved.length} approved actions done.` + (problems.length ? ` Not done: ${problems.map((p) => p.detail).join("; ")}.` : "");
  const state = { ...run.state, results, summary, ...(problems.length ? { escalation: "Some actions were not applied; check them by hand." } : {}) };
  await checkpoint(deps, run, { status: problems.length ? "escalated" : "completed", state });
}

/**
 * Moves a run forward as far as it can go without a person. Safe to call any
 * number of times, from any worker: it stops at approval and at terminal states.
 */
export async function advanceRun(deps: AgentDeps, runId: string): Promise<{ status: RunStatus | "missing" | "busy" }> {
  const client = await deps.pool.connect();
  try {
    const { rows } = await client.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext($1)) as ok", [`agent_run:${runId}`]);
    if (!rows[0]?.ok) return { status: "busy" };
    try {
      return await advanceLocked(deps, runId);
    } finally {
      await client.query("select pg_advisory_unlock(hashtext($1))", [`agent_run:${runId}`]);
    }
  } finally {
    client.release();
  }
}

async function advanceLocked(deps: AgentDeps, runId: string): Promise<{ status: RunStatus | "missing" }> {
  // `now` sets "today" for the facts (overridable in tests); expiry is always the wall clock,
  // because expires_at is written by the database clock.
  const today = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const run = await loadRun(deps.db, runId);
    if (!run) return { status: "missing" };
    try {
      if (TERMINAL.includes(run.status)) return { status: run.status };
      if (run.status !== "executing" && run.expires_at.getTime() < Date.now()) {
        await checkpoint(deps, run, { status: "expired" });
        continue;
      }
      switch (run.status) {
        case "queued":
          await checkpoint(deps, run, { status: "gathering" });
          break;
        case "gathering": {
          const facts = await gather(deps, run, today);
          if (facts.overdue.length === 0) await checkpoint(deps, run, { status: "completed", state: { facts, summary: "Nothing in this project is overdue." } });
          else await checkpoint(deps, run, { status: "planning", state: { facts } });
          break;
        }
        case "planning":
          await plan(deps, run);
          break;
        case "awaiting_approval":
          return { status: run.status };
        case "executing":
          await execute(deps, run);
          break;
      }
    } catch (err) {
      if (err instanceof LostRace) continue; // someone else moved it; look again
      throw err;
    }
  }
  const final = await loadRun(deps.db, runId);
  return { status: final?.status ?? "missing" };
}
