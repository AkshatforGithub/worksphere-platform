import { toPage } from "../../lib/pagination.js";
import type { Ctx } from "../../types.js";
import { listActivity } from "./repository.js";
import type { z } from "zod";
import type { activityQuery } from "./schemas.js";

export async function getActivity(ctx: Ctx, query: z.infer<typeof activityQuery>) {
  const { page, pageSize, ...filter } = query;
  const { rows, total } = await listActivity(ctx.db, ctx.user.orgId, filter, { page, pageSize });
  return toPage(rows, total, { page, pageSize });
}
