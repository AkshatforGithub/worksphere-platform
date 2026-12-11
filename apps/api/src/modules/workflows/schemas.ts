import { z } from "zod";
import { taskPriority, taskStatus } from "../tasks/schemas.js";

export const TRIGGERS = ["task.created", "task.status_changed", "task.assigned", "comment.added"] as const;
export type Trigger = (typeof TRIGGERS)[number];

/** Every condition must hold. They are checked against the task as the event left it. */
export const ruleConditions = z
  .object({
    status: taskStatus.optional(),
    priority: taskPriority.optional(),
  })
  .strict();
export type RuleConditions = z.infer<typeof ruleConditions>;

export const NOTIFY_TARGETS = ["assignee", "creator", "project_managers", "owners"] as const;

export const ruleAction = z.discriminatedUnion(
  "type",
  [
    z.object({ type: z.literal("notify"), target: z.enum(NOTIFY_TARGETS), message: z.string().trim().min(2).max(140).optional() }).strict(),
    z.object({ type: z.literal("set_priority"), priority: taskPriority }).strict(),
    z.object({ type: z.literal("assign"), userId: z.string().min(1).max(64) }).strict(),
  ],
  { error: "Choose notify, set_priority or assign" },
);
export type RuleAction = z.infer<typeof ruleAction>;

const name = z.string().trim().min(2, "Name must be at least 2 characters").max(80, "Name must be at most 80 characters");

export const createRuleBody = z
  .object({
    name,
    trigger: z.enum(TRIGGERS, { error: "Unknown trigger" }),
    conditions: ruleConditions.default({}),
    action: ruleAction,
    enabled: z.boolean().default(true),
  })
  .strict();

export const updateRuleBody = z
  .object({
    version: z.number({ message: "version is required" }).int().positive(),
    name: name.optional(),
    trigger: z.enum(TRIGGERS, { error: "Unknown trigger" }).optional(),
    conditions: ruleConditions.optional(),
    action: ruleAction.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, "Send at least one field to change");
