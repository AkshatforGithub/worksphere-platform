import { z } from "zod";
import { pageQuery } from "../../lib/pagination.js";
import { isoDate } from "../projects/schemas.js";

export const taskStatus = z.enum(["todo", "in_progress", "review", "done"]);
export const taskPriority = z.enum(["low", "medium", "high"]);
const id = z.string().min(1).max(64);

export const createTaskBody = z
  .object({
    title: z.string().trim().min(2, "Title must be at least 2 characters").max(200, "Title must be at most 200 characters"),
    description: z.string().trim().max(5000).default(""),
    status: taskStatus.default("todo"),
    priority: taskPriority.default("medium"),
    assigneeId: id.nullable().default(null),
    dueDate: isoDate.nullable().default(null),
    milestoneId: id.nullable().default(null),
    parentId: id.nullable().default(null),
  })
  .strict();

export const updateTaskBody = z
  .object({
    // The version the client last saw; a mismatch means someone else changed the task.
    version: z.number({ message: "version is required" }).int().positive(),
    title: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().max(5000).optional(),
    status: taskStatus.optional(),
    priority: taskPriority.optional(),
    assigneeId: id.nullable().optional(),
    dueDate: isoDate.nullable().optional(),
    milestoneId: id.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, "Send at least one field to change");

const csv = <T extends z.ZodType<string, string>>(item: T) =>
  z
    .string()
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(item).max(4));

export const listTasksQuery = pageQuery.extend({
  status: csv(taskStatus).optional(),
  priority: csv(taskPriority).optional(),
  assignee: z.union([z.literal("me"), z.literal("none"), id]).optional(),
  overdue: z.enum(["true", "false"]).optional(),
  q: z.string().trim().max(80).optional(),
  parentId: id.optional(),
  topLevel: z.enum(["true", "false"]).optional(),
  sort: z.enum(["due", "-due", "created", "-created", "number", "-number", "priority"]).default("number"),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListTasksQuery = z.infer<typeof listTasksQuery>;
