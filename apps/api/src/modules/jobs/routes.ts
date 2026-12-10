/**
 * Dead-letter inspection and controlled retry, for organization owners. An owner
 * sees only jobs that belong to their organization; retrying is audited.
 */
import { sql } from "drizzle-orm";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { retryDeadLetter, type DeadLetter } from "../../jobs/dead-letter.js";
import { auditFor } from "../../lib/audit.js";
import { ctxOf } from "../../lib/context.js";
import { AppError, conflict, forbidden, notFound } from "../../lib/errors.js";
import { can } from "../../lib/permissions.js";
import { parse } from "../../middleware/validate.js";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";

const listQuery = z.object({ status: z.enum(["dead", "retried", "discarded"]).default("dead") }).strict();

type Row = DeadLetter & { error: string; attempts: number; failed_at: Date; resolved_at: Date | null; resolved_by: string | null };

export function jobRoutes(deps: Deps): Router {
  const guard = (req: Request) => {
    const ctx = ctxOf(req, deps.db);
    if (!can(ctx.user.role, "jobs:manage")) throw forbidden("Only organization owners can manage failed jobs.");
    return ctx;
  };
  const find = async (orgId: string, id: string) => {
    const { rows } = await deps.db.execute<Row>(sql`select * from dead_letter_jobs where id = ${id} and org_id = ${orgId}`);
    if (!rows[0]) throw notFound("Failed job");
    return rows[0];
  };
  const view = (r: Row) => ({
    id: r.id, queue: r.queue, name: r.job_name, jobId: r.job_id, payload: r.payload, error: r.error, attempts: r.attempts,
    status: r.status, failedAt: r.failed_at, resolvedAt: r.resolved_at, resolvedBy: r.resolved_by,
  });

  const list = async (req: Request, res: Response) => {
    const ctx = guard(req);
    const q = parse(listQuery, req.query);
    const { rows } = await deps.db.execute<Row>(sql`
      select * from dead_letter_jobs where org_id = ${ctx.user.orgId} and status = ${q.status} order by failed_at desc limit 100`);
    res.json({ data: rows.map(view) });
  };

  const retry = async (req: Request, res: Response) => {
    const ctx = guard(req);
    if (!deps.queues) throw new AppError("UNAVAILABLE", "Background jobs are switched off.");
    const dead = await find(ctx.user.orgId, String(req.params.id));
    if (dead.status !== "dead") throw conflict(`This job was already ${dead.status}.`);
    const newJobId = await retryDeadLetter(deps.db, deps.queues, dead, ctx.user.id);
    await auditFor(ctx)(deps.db, { action: "job.retried", entityType: "dead_letter_job", entityId: dead.id, before: { status: "dead" }, after: { status: "retried", newJobId } });
    res.status(202).json({ data: { ...view(await find(ctx.user.orgId, dead.id)), newJobId } });
  };

  const discard = async (req: Request, res: Response) => {
    const ctx = guard(req);
    const dead = await find(ctx.user.orgId, String(req.params.id));
    if (dead.status !== "dead") throw conflict(`This job was already ${dead.status}.`);
    await deps.db.transaction(async (tx) => {
      await tx.execute(sql`update dead_letter_jobs set status = 'discarded', resolved_at = now(), resolved_by = ${ctx.user.id} where id = ${dead.id}`);
      await auditFor(ctx)(tx, { action: "job.discarded", entityType: "dead_letter_job", entityId: dead.id, before: { status: "dead" }, after: { status: "discarded" } });
    });
    res.json({ data: view(await find(ctx.user.orgId, dead.id)) });
  };

  return Router()
    .get("/jobs/dead", requireOrg(), list)
    .post("/jobs/dead/:id/retry", requireOrg(), retry)
    .post("/jobs/dead/:id/discard", requireOrg(), discard);
}
