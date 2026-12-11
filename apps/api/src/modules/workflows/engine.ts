/**
 * Runs a project's workflow rules for one committed event. Called by the event
 * job (jobs/processors/events.ts), so it must be safe to run again for the same
 * event:
 *
 *   - a rule that already handled the event has a row in workflow_rule_runs
 *     (unique per rule and event) and is skipped;
 *   - notifications carry a dedupe key per rule, event and person;
 *   - task changes check the current value first and go through the normal
 *     task service, with the task's version, as the rule's author.
 *
 * Changes a rule makes are marked (`data.via.workflowRuleId`), and events with
 * that mark trigger no rules, so rules can't set each other off in a loop.
 */
import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { AppError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { can, type WorkspaceRole } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { updateTask } from "../tasks/service.js";
import { ruleAction, ruleConditions, type RuleAction, type RuleConditions, type Trigger } from "./schemas.js";

export type RuleEvent = {
  id: string;
  org_id: string;
  project_id: string | null;
  task_id: string | null;
  actor_id: string;
  type: string;
  data: Record<string, unknown>;
  task_key: string | null;
  task_title: string | null;
};

type TaskFacts = { id: string; status: string; priority: string; assignee_id: string | null; created_by: string; version: number };
type RuleRow = { id: string; name: string; trigger: Trigger; conditions: unknown; action: unknown; created_by: string };
type Outcome = { outcome: "applied" | "skipped" | "failed"; detail: string; notified?: string[] };

/** Which triggers an event fires. Changes made by a rule fire none. */
export function triggersFor(type: string, data: Record<string, unknown>): Trigger[] {
  if (data.via) return [];
  const to = (data.to ?? {}) as Record<string, unknown>;
  switch (type) {
    case "task.created":
      return typeof data.assigneeId === "string" ? ["task.created", "task.assigned"] : ["task.created"];
    case "task.updated":
      return [...(typeof to.status === "string" ? (["task.status_changed"] as const) : []), ...(typeof to.assigneeId === "string" ? (["task.assigned"] as const) : [])];
    case "comment.added":
      return ["comment.added"];
    default:
      return [];
  }
}

/** The task as the event left it: values from the event win over the (possibly newer) row. */
export function factsAt(data: Record<string, unknown>, task: Pick<TaskFacts, "status" | "priority">) {
  const to = (data.to ?? {}) as Record<string, unknown>;
  const pick = (k: "status" | "priority") => (typeof to[k] === "string" ? to[k] : typeof data[k] === "string" ? data[k] : task[k]) as string;
  return { status: pick("status"), priority: pick("priority") };
}

export function conditionsHold(c: RuleConditions, facts: { status: string; priority: string }): boolean {
  return (!c.status || c.status === facts.status) && (!c.priority || c.priority === facts.priority);
}

export async function runWorkflowRules(db: Db, event: RuleEvent): Promise<{ applied: number; notified: string[] }> {
  const triggers = triggersFor(event.type, event.data);
  if (!event.project_id || !event.task_id || triggers.length === 0) return { applied: 0, notified: [] };

  const { rows: rules } = await db.execute<RuleRow>(sql`
    select id, name, trigger, conditions, action, created_by from workflow_rules
     where org_id = ${event.org_id} and project_id = ${event.project_id} and enabled
       and trigger in (${sql.join(triggers.map((t) => sql`${t}`), sql`, `)})
     order by created_at, id`);
  if (rules.length === 0) return { applied: 0, notified: [] };

  let applied = 0;
  const notified: string[] = [];
  for (const rule of rules) {
    const done = await db.execute(sql`select 1 from workflow_rule_runs where rule_id = ${rule.id} and event_id = ${event.id}`);
    if (done.rows.length) continue;
    // Re-read per rule: an earlier rule may have changed the task (and its version).
    const task = await loadTask(db, event.org_id, event.task_id);
    const result = await runRule(db, event, rule, task);
    if (!result) continue; // conditions don't hold: nothing to record
    await db.execute(sql`
      insert into workflow_rule_runs (id, org_id, rule_id, event_id, outcome, detail)
      values (${newId("wfx")}, ${event.org_id}, ${rule.id}, ${event.id}, ${result.outcome}, ${result.detail})
      on conflict (rule_id, event_id) do nothing`);
    if (result.outcome === "applied") applied++;
    notified.push(...(result.notified ?? []));
  }
  return { applied, notified };
}

async function loadTask(db: Db, orgId: string, taskId: string) {
  const { rows } = await db.execute<TaskFacts>(sql`
    select id, status, priority, assignee_id, created_by, version from tasks where id = ${taskId} and org_id = ${orgId}`);
  return rows[0] ?? null;
}

async function runRule(db: Db, event: RuleEvent, rule: RuleRow, task: TaskFacts | null): Promise<Outcome | null> {
  if (!task) return { outcome: "skipped", detail: "The task no longer exists." };
  const conditions = ruleConditions.safeParse(rule.conditions);
  const action = ruleAction.safeParse(rule.action);
  if (!conditions.success || !action.success) return { outcome: "failed", detail: "The rule is no longer valid. Edit and save it again." };
  if (!conditionsHold(conditions.data, factsAt(event.data, task))) return null;

  // The rule acts as its author, with the author's current role.
  const { rows } = await db.execute<{ id: string; name: string; email: string; role: WorkspaceRole; org_name: string }>(sql`
    select u.id, u.name, u.email, m.role, o.name as org_name
      from memberships m join users u on u.id = m.user_id join organizations o on o.id = m.org_id
     where m.org_id = ${event.org_id} and m.user_id = ${rule.created_by}`);
  const author = rows[0];
  if (!author || !can(author.role, "workflow:manage")) return { outcome: "skipped", detail: "The rule's author can no longer manage rules." };
  const ctx: Ctx = {
    db,
    user: { id: author.id, name: author.name, email: author.email, role: author.role, orgId: event.org_id, orgName: author.org_name },
    requestId: `wf_${event.id}`,
  };

  try {
    return await apply(ctx, event, rule, task, action.data);
  } catch (err) {
    // A stale version means someone edited the task meanwhile: let the job retry with fresh data.
    if (err instanceof AppError && err.code !== "CONFLICT") return { outcome: "failed", detail: err.message };
    throw err;
  }
}

async function apply(ctx: Ctx, event: RuleEvent, rule: RuleRow, task: TaskFacts, action: RuleAction): Promise<Outcome> {
  const via = { workflowRuleId: rule.id };
  switch (action.type) {
    case "set_priority":
      if (task.priority === action.priority) return { outcome: "skipped", detail: `Priority is already ${action.priority}.` };
      await updateTask(ctx, task.id, { version: task.version, priority: action.priority }, via);
      return { outcome: "applied", detail: `Set priority to ${action.priority}.` };
    case "assign":
      if (task.assignee_id === action.userId) return { outcome: "skipped", detail: "Already assigned to that person." };
      await updateTask(ctx, task.id, { version: task.version, assigneeId: action.userId }, via);
      return { outcome: "applied", detail: "Assigned the task." };
    case "notify": {
      const targets = await notifyTargets(ctx.db, event.org_id, task, action.target);
      const people = targets.filter((id) => id !== event.actor_id);
      if (people.length === 0) return { outcome: "skipped", detail: "Nobody to notify." };
      const title = action.message ?? `Rule "${rule.name}" matched`;
      const body = event.task_key ? `${event.task_key}: ${event.task_title ?? ""}` : "";
      const created: string[] = [];
      for (const userId of people) {
        const { rows } = await ctx.db.execute<{ user_id: string }>(sql`
          insert into notifications (id, org_id, user_id, type, title, body, project_id, task_id, event_id, dedupe_key)
          select ${newId("ntf")}, ${event.org_id}, ${userId}, 'workflow.rule', ${title}, ${body}, ${event.project_id}, ${event.task_id}, ${event.id},
                 ${`wf:${rule.id}:${event.id}:${userId}`}
           where exists (select 1 from memberships m where m.org_id = ${event.org_id} and m.user_id = ${userId})
          on conflict (dedupe_key) do nothing
          returning user_id`);
        if (rows[0]) created.push(rows[0].user_id);
      }
      return { outcome: "applied", detail: `Notified ${people.length} ${people.length === 1 ? "person" : "people"}.`, notified: created };
    }
  }
}

async function notifyTargets(db: Db, orgId: string, task: TaskFacts, target: "assignee" | "creator" | "project_managers" | "owners"): Promise<string[]> {
  if (target === "assignee") return task.assignee_id ? [task.assignee_id] : [];
  if (target === "creator") return [task.created_by];
  const role = target === "owners" ? "org_owner" : "project_manager";
  const { rows } = await db.execute<{ user_id: string }>(sql`select user_id from memberships where org_id = ${orgId} and role = ${role} order by user_id`);
  return rows.map((r) => r.user_id);
}
