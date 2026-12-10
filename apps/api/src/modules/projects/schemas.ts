import { z } from "zod";
import { pageQuery } from "../../lib/pagination.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD").refine((v) => !Number.isNaN(Date.parse(v)), "Not a real date");

export const projectStatus = z.enum(["active", "on_hold", "completed"]);

export const createProjectBody = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(80, "Name must be at most 80 characters"),
    key: z.string().trim().toUpperCase().regex(/^[A-Z]{2,6}$/, "Key must be 2–6 letters, e.g. WS"),
    description: z.string().trim().max(500, "Keep the description under 500 characters").default(""),
    dueDate: isoDate.nullable().default(null),
  })
  .strict();

export const updateProjectBody = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500),
    status: projectStatus,
    dueDate: isoDate.nullable(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Send at least one field to change");

export const listProjectsQuery = pageQuery.extend({
  status: projectStatus.optional(),
  q: z.string().trim().max(80).optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
});

export { isoDate };
