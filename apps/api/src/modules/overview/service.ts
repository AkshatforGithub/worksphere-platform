import type { Ctx } from "../../types.js";
import { listOrgTasks } from "../tasks/service.js";
import { countsFor } from "./repository.js";

/** Dashboard numbers for the caller's organization, plus the overdue tasks themselves. */
export async function getOverview(ctx: Ctx, today = new Date().toISOString().slice(0, 10)) {
  const [counts, overdue] = await Promise.all([
    countsFor(ctx.db, ctx.user.orgId, ctx.user.id, today),
    listOrgTasks(ctx, { overdue: "true", sort: "due", page: 1, pageSize: 20 }),
  ]);
  return { ...counts, overdueTasks: overdue.data };
}
