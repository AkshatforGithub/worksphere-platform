/**
 * Starting, viewing, approving and cancelling agent runs. The API never runs
 * the agent itself: it records the person's decision and queues the worker.
 */
import { sql } from "drizzle-orm";
import type { Ctx, Deps } from "../../types.js";
import { auditFor } from "../../lib/audit.js";
import { AppError, conflict, forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { can } from "../../lib/permissions.js";
import { jobId } from "../../jobs/queues.js";
import { getProject } from "../projects/service.js";
import { loadRun, type RunRow } from "./engine.js";
import { TERMINAL } from "./types.js";

export function agentsEnabled(deps: Deps, kind: string) {
  return deps.config.AI_AGENTS.split(",").map((s) => s.trim()).includes(kind);
}

function guard(ctx: Ctx) {
  if (!can(ctx.user.role, "agent:run")) throw forbidden("Only owners and project managers can run the triage agent.");
}

async function runFor(ctx: Ctx, runId: string): Promise<RunRow> {
  const run = await loadRun(ctx.db, runId);
  // Another organization's run looks exactly like a missing one.
  if (!run || run.org_id !== ctx.user.orgId) throw notFound("Agent run");
  return run;
}

export async function runView(ctx: Ctx, run: RunRow) {
  const { rows: steps } = await ctx.db.execute<{ seq: number; tool: string | null; status: string; output: unknown; error: string | null; finished_at: Date | null }>(sql`
    select seq, tool, status, output, error, finished_at from agent_steps where run_id = ${run.id} order by seq`);
  const s = run.state;
  return {
    id: run.id,
    projectId: run.project_id,
    kind: run.kind,
    status: run.status,
    goal: run.goal,
    version: run.version,
    iterations: run.iterations,
    expiresAt: run.expires_at,
    error: run.error,
    facts: s.facts ? { today: s.facts.today, overdue: s.facts.overdue.length, workloadSource: s.facts.workloadSource } : null,
    plan: s.plan ?? [],
    rejected: s.rejected ?? [],
    planner: s.planner ? { mode: s.planner.mode, model: s.planner.model ?? null, attempts: s.planner.attempts, fallbackReason: s.planner.fallbackReason ?? null } : null,
    approvedIds: s.approvedIds ?? [],
    approvedBy: run.approved_by,
    results: s.results ?? [],
    summary: s.summary ?? null,
    escalation: s.escalation ?? null,
    steps,
  };
}

export async function startRun(deps: Deps, ctx: Ctx, projectId: string, goal: string) {
  guard(ctx);
  if (!agentsEnabled(deps, "triage")) throw new AppError("UNAVAILABLE", "The triage agent is switched off.");
  if (!deps.queues) throw new AppError("UNAVAILABLE", "Background jobs are switched off, so the agent can't run.");
  const project = await getProject(ctx, projectId);
  const { rows: active } = await ctx.db.execute<{ id: string }>(sql`
    select id from agent_runs where org_id = ${ctx.user.orgId} and project_id = ${project.id}
       and status not in ${sql.raw(`(${TERMINAL.map((t) => `'${t}'`).join(", ")})`)} and expires_at > now() limit 1`);
  if (active[0]) throw conflict("A triage run is already in progress for this project.", { runId: active[0].id });

  const id = newId("run");
  const hours = deps.config.AGENT_APPROVAL_HOURS;
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into agent_runs (id, org_id, project_id, user_id, kind, status, goal, expires_at)
      values (${id}, ${ctx.user.orgId}, ${project.id}, ${ctx.user.id}, 'triage', 'queued', ${goal}, now() + make_interval(hours => ${hours}))`);
    await auditFor(ctx)(tx, { action: "agent.run_started", entityType: "agent_run", entityId: id, after: { projectId: project.id, kind: "triage", goal } });
  });
  await deps.queues.agents.add("agent.advance", { runId: id }, { jobId: jobId("agent", id, "start") });
  return runView(ctx, (await loadRun(ctx.db, id))!);
}

export async function getRun(ctx: Ctx, runId: string) {
  guard(ctx);
  return runView(ctx, await runFor(ctx, runId));
}

export async function listRuns(ctx: Ctx, projectId: string) {
  guard(ctx);
  const project = await getProject(ctx, projectId);
  const { rows } = await ctx.db.execute<{ id: string }>(sql`
    select id from agent_runs where org_id = ${ctx.user.orgId} and project_id = ${project.id} order by created_at desc limit 10`);
  return Promise.all(rows.map(async (r) => runView(ctx, (await loadRun(ctx.db, r.id))!)));
}

/** The approval gate: only the actions a person ticks are ever executed. */
export async function approveRun(deps: Deps, ctx: Ctx, runId: string, input: { version: number; actionIds: string[] }) {
  guard(ctx);
  if (!deps.queues) throw new AppError("UNAVAILABLE", "Background jobs are switched off, so the agent can't run.");
  const run = await runFor(ctx, runId);
  if (run.status !== "awaiting_approval") throw conflict(`This run is ${run.status.replace("_", " ")}, not waiting for approval.`);
  if (run.expires_at.getTime() < Date.now()) {
    await ctx.db.execute(sql`update agent_runs set status = 'expired', version = version + 1, updated_at = now() where id = ${run.id} and version = ${run.version}`);
    throw conflict("This plan expired. Start a new run to get a fresh one.");
  }
  const known = new Set((run.state.plan ?? []).map((a) => a.id));
  const unknown = input.actionIds.filter((a) => !known.has(a));
  if (unknown.length) throw new AppError("VALIDATION", "Some actions are not part of this plan.", { actionIds: `Unknown: ${unknown.join(", ")}` });
  const approvedIds = [...new Set(input.actionIds)];

  await ctx.db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`
      update agent_runs set status = 'executing', approved_by = ${ctx.user.id}, approved_at = now(),
             state = state || ${JSON.stringify({ approvedIds })}::jsonb, version = version + 1, updated_at = now()
       where id = ${run.id} and version = ${input.version} and status = 'awaiting_approval' returning id`);
    if (!rows[0]) throw conflict("This run changed since you loaded it. Reload and try again.", { version: `Current version is ${run.version}` });
    await auditFor(ctx)(tx, {
      action: "agent.run_approved",
      entityType: "agent_run",
      entityId: run.id,
      before: { status: "awaiting_approval" },
      after: { status: "executing", approved: approvedIds, declined: [...known].filter((a) => !approvedIds.includes(a)) },
    });
  });
  await deps.queues.agents.add("agent.advance", { runId: run.id }, { jobId: jobId("agent", run.id, "execute") });
  return runView(ctx, (await loadRun(ctx.db, run.id))!);
}

export async function cancelRun(ctx: Ctx, runId: string, input: { version: number }) {
  guard(ctx);
  const run = await runFor(ctx, runId);
  if (TERMINAL.includes(run.status)) throw conflict(`This run is already ${run.status}.`);
  if (run.status === "executing") throw conflict("This run is already applying approved changes and can't be cancelled.");
  await ctx.db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`
      update agent_runs set status = 'cancelled', version = version + 1, updated_at = now()
       where id = ${run.id} and version = ${input.version} and status not in ('executing', 'completed', 'escalated', 'failed', 'cancelled', 'expired') returning id`);
    if (!rows[0]) throw conflict("This run changed since you loaded it. Reload and try again.", { version: `Current version is ${run.version}` });
    await auditFor(ctx)(tx, { action: "agent.run_cancelled", entityType: "agent_run", entityId: run.id, before: { status: run.status }, after: { status: "cancelled" } });
  });
  return runView(ctx, (await loadRun(ctx.db, run.id))!);
}
