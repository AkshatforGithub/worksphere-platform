/**
 * Tools the assistant may propose. A tool call from the model is only a
 * proposal: it is checked against the allowlist, the caller's permissions and
 * the argument schema, stored, and shown to the person who asked. Nothing
 * changes until they confirm, and the API re-checks everything at that point.
 */
import { z } from "zod";
import type { Permission } from "../lib/permissions.js";
import type { ToolSpec } from "./providers.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine((v) => !Number.isNaN(Date.parse(v)), "Not a real date");

export const createTaskArgs = z
  .object({
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(2000).optional(),
    priority: z.enum(["low", "medium", "high"]).optional(),
    dueDate: isoDate.optional(),
    assigneeName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type CreateTaskArgs = z.infer<typeof createTaskArgs>;

type ToolDefinition<A extends z.ZodType> = {
  spec: ToolSpec;
  args: A;
  /** The permission the confirming user needs. */
  permission: Permission;
  summarize: (args: z.infer<A>) => string;
};

export const TOOLS = {
  create_task: {
    spec: {
      name: "create_task",
      description:
        "Propose a new task in the current project. The user must confirm before it is created. Use only when the user asks for a task to be created.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 2, maxLength: 200 },
          description: { type: "string", maxLength: 2000 },
          priority: { type: "string", enum: ["low", "medium", "high"] },
          dueDate: { type: "string", description: "YYYY-MM-DD" },
          assigneeName: { type: "string", description: "Full name of a project member, exactly as in the records" },
        },
      },
    },
    args: createTaskArgs,
    permission: "task:create",
    summarize: (a) =>
      [`Create task "${a.title}"`, a.priority ? `${a.priority} priority` : null, a.dueDate ? `due ${a.dueDate}` : null, a.assigneeName ? `for ${a.assigneeName}` : null]
        .filter(Boolean)
        .join(", "),
  } satisfies ToolDefinition<typeof createTaskArgs>,
} as const;

export type ToolName = keyof typeof TOOLS;
export const isToolName = (name: string): name is ToolName => Object.hasOwn(TOOLS, name);

/** The tools this deployment allows (AI_TOOLS), in registry order. Unknown names are ignored. */
export function allowedTools(csv: string): ToolName[] {
  const wanted = new Set(csv.split(",").map((s) => s.trim()).filter(Boolean));
  return (Object.keys(TOOLS) as ToolName[]).filter((n) => wanted.has(n));
}
