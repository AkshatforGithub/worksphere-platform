import { z } from "zod";
import { isoDate } from "../projects/schemas.js";

export const createMilestoneBody = z
  .object({ name: z.string().trim().min(2, "Name must be at least 2 characters").max(80), dueDate: isoDate.nullable().default(null) })
  .strict();

export const updateMilestoneBody = z
  .object({ name: z.string().trim().min(2).max(80), dueDate: isoDate.nullable(), status: z.enum(["open", "done"]) })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Send at least one field to change");
