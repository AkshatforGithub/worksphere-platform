import { z } from "zod";
import { pageQuery } from "../../lib/pagination.js";

export const listAuditQuery = pageQuery
  .extend({
    action: z.string().trim().max(60).regex(/^[a-z_.]+$/, "Letters, dots and underscores only").optional(),
    entityType: z.string().trim().max(40).regex(/^[a-z_]+$/, "Letters and underscores only").optional(),
    actorId: z.string().trim().max(60).optional(),
    from: z.iso.date("Use YYYY-MM-DD").optional(),
    to: z.iso.date("Use YYYY-MM-DD").optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: "`from` must be on or before `to`", path: ["from"] });
export type ListAuditQuery = z.infer<typeof listAuditQuery>;
