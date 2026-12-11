import { and, desc, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { memberships, users, workflowRuleRuns, workflowRules } from "../../db/schema.js";
import { auditFor } from "../../lib/audit.js";
import { AppError, forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { getProject } from "../projects/service.js";
import type { createRuleBody, RuleAction, updateRuleBody } from "./schemas.js";

/** Enough for real projects, small enough that one event can't fan out into hundreds of actions. */
export const MAX_RULES_PER_PROJECT = 25;

const assertManage = (ctx: Ctx) => {
  if (!can(ctx.user.role, "workflow:manage")) throw forbidden("Only owners and project managers can manage workflow rules.");
};

const columns = {
  id: workflowRules.id,
  projectId: workflowRules.projectId,
  name: workflowRules.name,
  trigger: workflowRules.trigger,
  conditions: workflowRules.conditions,
  action: workflowRules.action,
  enabled: workflowRules.enabled,
  version: workflowRules.version,
  createdBy: workflowRules.createdBy,
  createdByName: users.name,
  createdAt: workflowRules.createdAt,
  updatedAt: workflowRules.updatedAt,
  lastRunAt: sql<string | null>`(select max(r.created_at) from ${workflowRuleRuns} r where r.rule_id = "workflow_rules"."id")`,
  runsApplied: sql<number>`(select count(*)::int from ${workflowRuleRuns} r where r.rule_id = "workflow_rules"."id" and r.outcome = 'applied')`,
};

async function findRule(ctx: Ctx, id: string) {
  const [row] = await ctx.db
    .select(columns)
    .from(workflowRules)
    .innerJoin(users, eq(users.id, workflowRules.createdBy))
    .where(and(eq(workflowRules.id, id), eq(workflowRules.orgId, ctx.user.orgId)))
    .limit(1);
  return row ?? null;
}

export async function getRule(ctx: Ctx, id: string) {
  const rule = await findRule(ctx, id);
  if (!rule) throw notFound("Workflow rule");
  return rule;
}

export async function listRules(ctx: Ctx, projectId: string) {
  await getProject(ctx, projectId);
  return ctx.db
    .select(columns)
    .from(workflowRules)
    .innerJoin(users, eq(users.id, workflowRules.createdBy))
    .where(and(eq(workflowRules.orgId, ctx.user.orgId), eq(workflowRules.projectId, projectId)))
    .orderBy(workflowRules.createdAt, workflowRules.id);
}

/** An "assign" action may only name someone in the organization who can hold tasks. */
async function checkAction(ctx: Ctx, action: RuleAction | undefined) {
  if (action?.type !== "assign") return;
  const [m] = await ctx.db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.orgId, ctx.user.orgId), eq(memberships.userId, action.userId)))
    .limit(1);
  if (!m || m.role === "auditor") throw new AppError("VALIDATION", "Some fields are invalid.", { "action.userId": "Not a member who can be assigned tasks" });
}

export async function createRule(ctx: Ctx, projectId: string, input: z.infer<typeof createRuleBody>) {
  assertManage(ctx);
  await getProject(ctx, projectId);
  await checkAction(ctx, input.action);
  const id = newId("wfr");
  await ctx.db.transaction(async (tx) => {
    // Locks the project's rule list so two concurrent creates can't both slip under the limit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`workflow_rules:${projectId}`}))`);
    const [{ n }] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from workflow_rules where org_id = ${ctx.user.orgId} and project_id = ${projectId}`)).rows;
    if (n >= MAX_RULES_PER_PROJECT) throw new AppError("CONFLICT", `A project can have at most ${MAX_RULES_PER_PROJECT} rules. Delete one first.`);
    await tx.insert(workflowRules).values({ id, orgId: ctx.user.orgId, projectId, createdBy: ctx.user.id, ...input });
    await auditFor(ctx)(tx, { action: "workflow_rule.created", entityType: "workflow_rule", entityId: id, after: { projectId, ...input } });
  });
  return getRule(ctx, id);
}

export async function updateRule(ctx: Ctx, id: string, input: z.infer<typeof updateRuleBody>) {
  assertManage(ctx);
  const current = await getRule(ctx, id);
  await checkAction(ctx, input.action);
  const { version, ...changes } = input;
  await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .update(workflowRules)
      .set({ ...changes, version: sql`${workflowRules.version} + 1`, updatedAt: new Date() })
      .where(and(eq(workflowRules.id, id), eq(workflowRules.orgId, ctx.user.orgId), eq(workflowRules.version, version)))
      .returning({ id: workflowRules.id });
    if (!rows[0]) throw new AppError("CONFLICT", "Someone else changed this rule. Reload it and try again.", { version: `Current version is ${current.version}` });
    const before = Object.fromEntries(Object.keys(changes).map((k) => [k, current[k as keyof typeof current]]));
    await auditFor(ctx)(tx, { action: "workflow_rule.updated", entityType: "workflow_rule", entityId: id, before, after: changes });
  });
  return getRule(ctx, id);
}

export async function deleteRule(ctx: Ctx, id: string) {
  assertManage(ctx);
  const current = await getRule(ctx, id);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(workflowRules).where(and(eq(workflowRules.id, id), eq(workflowRules.orgId, ctx.user.orgId)));
    await auditFor(ctx)(tx, {
      action: "workflow_rule.deleted",
      entityType: "workflow_rule",
      entityId: id,
      before: { projectId: current.projectId, name: current.name, trigger: current.trigger, conditions: current.conditions, action: current.action },
    });
  });
}

/** The latest runs of a rule: what it did, skipped or failed, and why. */
export async function listRuns(ctx: Ctx, ruleId: string) {
  await getRule(ctx, ruleId);
  return ctx.db
    .select({ id: workflowRuleRuns.id, eventId: workflowRuleRuns.eventId, outcome: workflowRuleRuns.outcome, detail: workflowRuleRuns.detail, createdAt: workflowRuleRuns.createdAt })
    .from(workflowRuleRuns)
    .where(and(eq(workflowRuleRuns.ruleId, ruleId), eq(workflowRuleRuns.orgId, ctx.user.orgId)))
    .orderBy(desc(workflowRuleRuns.createdAt))
    .limit(50);
}
