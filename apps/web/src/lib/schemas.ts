/**
 * Input schemas shared by forms (client-side feedback) and server actions
 * (the authoritative check). The server never trusts that the client ran them.
 */
import { z } from "zod";
import { INVITABLE_ROLES } from "@/lib/auth/roles";
import { NOTIFY_TARGETS, WORKFLOW_TRIGGERS } from "@/features/workflows/types";

const trimmed = (field: string) => z.string({ error: `${field} is required` }).trim();

export const loginSchema = z.object({
  email: trimmed("Email").min(1, "Email is required").max(254).pipe(z.email("Enter a valid email address")),
  // Not trimmed: spaces can be part of a password. Length only; the API checks it.
  password: z.string({ error: "Password is required" }).min(1, "Password is required").max(128, "Passwords are at most 128 characters"),
});
export type LoginInput = z.infer<typeof loginSchema>;

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export const createProjectSchema = z.object({
  name: trimmed("Name").min(3, "Name must be at least 3 characters").max(80, "Name must be 80 characters or fewer"),
  key: trimmed("Key")
    .toUpperCase()
    .regex(/^[A-Z]{2,6}$/, "Key must be 2–6 letters, e.g. WS"),
  // Optional fields: browsers and form libraries may send "", null or nothing; all mean "not set".
  description: z.preprocess(
    (v) => v ?? "",
    z.string().trim().max(500, "Description must be 500 characters or fewer"),
  ),
  dueDate: z
    .preprocess((v) => v ?? "", z.string({ error: "Enter a valid date" }).trim())
    .refine((v) => v === "" || (isoDate.test(v) && !Number.isNaN(Date.parse(v))), "Enter a valid date")
    .transform((v) => (v === "" ? null : v)),
});
export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type CreateProjectValues = z.output<typeof createProjectSchema>;

export const inviteMemberSchema = z.object({
  email: trimmed("Email").min(1, "Email is required").max(254).toLowerCase().pipe(z.email("Enter a valid email address")),
  role: z.enum(INVITABLE_ROLES, { error: "Choose a role" }),
});
export type InviteMemberInput = z.input<typeof inviteMemberSchema>;
export type InviteMemberValues = z.output<typeof inviteMemberSchema>;

const TASK_STATUSES = ["todo", "in_progress", "review", "done"] as const;
const TASK_PRIORITIES = ["low", "medium", "high"] as const;

/**
 * The rule form. Flat fields (easy to bind to inputs); the server action turns
 * them into the API's { conditions, action } shape. Empty condition = "any".
 */
export const workflowRuleSchema = z
  .object({
    name: trimmed("Name").min(2, "Name must be at least 2 characters").max(80, "Name must be 80 characters or fewer"),
    trigger: z.enum(WORKFLOW_TRIGGERS, { error: "Choose when the rule runs" }),
    status: z.enum(["", ...TASK_STATUSES]).default(""),
    priority: z.enum(["", ...TASK_PRIORITIES]).default(""),
    actionType: z.enum(["notify", "set_priority", "assign"], { error: "Choose what the rule does" }),
    target: z.enum(NOTIFY_TARGETS).default("assignee"),
    message: z.string().trim().max(140, "Keep the message under 140 characters").default(""),
    setPriority: z.enum(TASK_PRIORITIES).default("high"),
    userId: z.string().trim().max(64).default(""),
  })
  .superRefine((v, ctx) => {
    if (v.actionType === "assign" && !v.userId) ctx.addIssue({ code: "custom", path: ["userId"], message: "Choose who gets the task" });
    if (v.actionType === "notify" && v.message && v.message.length < 2) ctx.addIssue({ code: "custom", path: ["message"], message: "Write at least 2 characters, or leave it empty" });
  });
export type WorkflowRuleInput = z.input<typeof workflowRuleSchema>;
export type WorkflowRuleValues = z.output<typeof workflowRuleSchema>;

/** The API's body for a rule built from the form's values. */
export function toRuleBody(v: WorkflowRuleValues) {
  const conditions = { ...(v.status ? { status: v.status } : {}), ...(v.priority ? { priority: v.priority } : {}) };
  const action =
    v.actionType === "notify"
      ? { type: "notify" as const, target: v.target, ...(v.message ? { message: v.message } : {}) }
      : v.actionType === "set_priority"
        ? { type: "set_priority" as const, priority: v.setPriority }
        : { type: "assign" as const, userId: v.userId };
  return { name: v.name, trigger: v.trigger, conditions, action };
}
