import { z } from "zod";
import { pageQuery } from "../../lib/pagination.js";

export const activityQuery = pageQuery.extend({
  projectId: z.string().max(64).optional(),
  taskId: z.string().max(64).optional(),
});
