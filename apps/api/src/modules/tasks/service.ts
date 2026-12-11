import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { milestones } from "../../db/schema.js";
import { AppError, forbidden, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { toPage } from "../../lib/pagination.js";
import { can } from "../../lib/permissions.js";
import type { Ctx } from "../../types.js";
import { auditFor } from "../../lib/audit.js";
import { removeTaskKnowledge } from "../../ai/knowledge.js";
import { recordActivity } from "../activity/repository.js";
import { isAssignable } from "../organizations/repository.js";
import { getProject } from "../projects/service.js";
import { takeTaskNumber } from "../projects/repository.js";
import * as repo from "./repository.js";
import type { createTaskBody, ListTasksQuery, updateTaskBody } from "./schemas.js";

const today = () => new Date().toISOString().slice(0, 10);

/** Assignees, milestones and parents must belong to the same organization and project. */
async function checkReferences(ctx: Ctx, projectId: string, refs: { assigneeId?: string | null; milestoneId?: string | null; parentId?: string | null }) {
  const errors: Record<string, string> = {};
  if (refs.assigneeId && !(await isAssignable(ctx.db, ctx.user.orgId, refs.assigneeId))) errors.assigneeId = "Not a member who can be assigned tasks";
  if (refs.milestoneId) {
    const [m] = await ctx.db
      .select({ id: milestones.id })
      .from(milestones)
      .where(and(eq(milestones.id, refs.milestoneId), eq(milestones.projectId, projectId), eq(milestones.orgId, ctx.user.orgId)));
    if (!m) errors.milestoneId = "Not a milestone of this project";
  }
  if (refs.parentId) {
    const parent = await repo.findTaskRow(ctx.db, ctx.user.orgId, refs.parentId);
    if (!parent || parent.projectId !== projectId) errors.parentId = "Not a task in this project";
    else if (parent.parentId) errors.parentId = "Subtasks can't have their own subtasks";
  }
  if (Object.keys(errors).length) throw new AppError("VALIDATION", "Some fields are invalid.", errors);
}

export async function listProjectTasks(ctx: Ctx, projectId: string, query: ListTasksQuery) {
  await getProject(ctx, projectId);
  const { rows, total } = await repo.listTasks(ctx.db, ctx.user.orgId, ctx.user.id, projectId, query, today());
  return toPage(rows, total, query);
}

/** Tasks across all projects in the organization, e.g. `?assignee=me`. */
export async function listOrgTasks(ctx: Ctx, query: ListTasksQuery) {
  const { rows, total } = await repo.listTasks(ctx.db, ctx.user.orgId, ctx.user.id, null, query, today());
  return toPage(rows, total, query);
}

export async function getTask(ctx: Ctx, id: string) {
  const task = await repo.findTask(ctx.db, ctx.user.orgId, id);
  if (!task) throw notFound("Task");
  const subtasks = task.parentId
    ? []
    : (await repo.listTasks(ctx.db, ctx.user.orgId, ctx.user.id, task.projectId, { parentId: task.id, sort: "number", page: 1, pageSize: 200 }, today())).rows;
  return { ...task, subtasks };
}

export async function createTask(ctx: Ctx, projectId: string, input: z.infer<typeof createTaskBody>) {
  if (!can(ctx.user.role, "task:create")) throw forbidden();
  await getProject(ctx, projectId);
  await checkReferences(ctx, projectId, input);
  const id = newId("tsk");
  await ctx.db.transaction(async (tx) => {
    const number = await takeTaskNumber(tx, ctx.user.orgId, projectId);
    if (number === null) throw notFound("Project");
    await repo.insertTask(tx, { id, orgId: ctx.user.orgId, projectId, number, createdBy: ctx.user.id, ...input });
    await recordActivity(tx, ctx, {
      projectId,
      taskId: id,
      type: "task.created",
      // The starting state, so exports can rebuild each task's history from events alone.
      data: { title: input.title, number, status: input.status, priority: input.priority, assigneeId: input.assigneeId, dueDate: input.dueDate },
    });
  });
  return getTask(ctx, id);
}

/**
 * `via` marks a change made on someone's behalf by automation (a workflow rule);
 * it is stored on the activity event so rules never react to their own changes.
 */
export async function updateTask(ctx: Ctx, id: string, input: z.infer<typeof updateTaskBody>, via?: { workflowRuleId: string }) {
  const current = await repo.findTaskRow(ctx.db, ctx.user.orgId, id);
  if (!current) throw notFound("Task");

  // Members may edit tasks assigned to them or that they created, and may only assign to themselves.
  if (!can(ctx.user.role, "task:update_any")) {
    if (current.assigneeId !== ctx.user.id && current.createdBy !== ctx.user.id) throw forbidden("You can only edit tasks assigned to you.");
    if (input.assigneeId !== undefined && input.assigneeId !== null && input.assigneeId !== ctx.user.id) {
      throw forbidden("Only owners and project managers can assign tasks to other people.");
    }
  }
  await checkReferences(ctx, current.projectId, { assigneeId: input.assigneeId, milestoneId: input.milestoneId });

  const { version, ...changes } = input;
  await ctx.db.transaction(async (tx) => {
    if (!(await repo.updateTaskIfVersion(tx, ctx.user.orgId, id, version, changes))) {
      throw new AppError("CONFLICT", "Someone else changed this task. Reload it and try again.", { version: `Current version is ${current.version}` });
    }
    const from = Object.fromEntries(Object.keys(changes).map((k) => [k, current[k as keyof typeof current]]));
    await recordActivity(tx, ctx, { projectId: current.projectId, taskId: id, type: "task.updated", data: { from, to: changes, ...(via ? { via } : {}) } });
  });
  return getTask(ctx, id);
}

export async function deleteTask(ctx: Ctx, id: string) {
  if (!can(ctx.user.role, "task:delete")) throw forbidden("Only owners and project managers can delete tasks.");
  const current = await repo.findTaskRow(ctx.db, ctx.user.orgId, id);
  if (!current) throw notFound("Task");
  await ctx.db.transaction(async (tx) => {
    await recordActivity(tx, ctx, { projectId: current.projectId, type: "task.deleted", data: { title: current.title, number: current.number } });
    await auditFor(ctx)(tx, { action: "task.deleted", entityType: "task", entityId: id, before: { title: current.title, number: current.number, status: current.status, assigneeId: current.assigneeId } });
    // Before the delete, while the subtask tree is still there to walk.
    await removeTaskKnowledge(tx, ctx.user.orgId, id);
    await repo.deleteTask(tx, ctx.user.orgId, id);
  });
}
