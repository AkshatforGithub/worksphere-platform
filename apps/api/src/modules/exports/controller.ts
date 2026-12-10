import type { Request, Response } from "express";
import { z } from "zod";
import { forbidden } from "../../lib/errors.js";
import { can } from "../../lib/permissions.js";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { activityPage } from "./repository.js";

const query = z
  .object({
    since: z.iso.datetime({ offset: true }).optional(),
    until: z.iso.datetime({ offset: true }).optional(),
    projectId: z.string().min(1).max(64).optional(),
  })
  .strict();

const PAGE = 1000;

/**
 * GET /exports/activity — the organization's activity as NDJSON, one event per
 * line, oldest first, streamed page by page so neither side holds the whole
 * history. Owners and project managers only. The Python reports package reads
 * this format (packages/worksphere-reports).
 */
export const exportsController = (deps: Deps) => ({
  activity: async (req: Request, res: Response) => {
    const ctx = ctxOf(req, deps.db);
    if (!can(ctx.user.role, "activity:export")) throw forbidden("Only owners and project managers can export activity.");
    const q = parse(query, req.query);
    res.status(200).set({ "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "content-disposition": 'attachment; filename="activity.ndjson"' });

    let closed = false;
    res.on("close", () => (closed = true));
    let after: { at: string; id: string } | null = null;
    let total = 0;
    while (!closed) {
      const rows = await activityPage(deps.db, ctx.user.orgId, { after, since: q.since ?? null, until: q.until ?? null, projectId: q.projectId ?? null, limit: PAGE });
      for (const r of rows) {
        const line = JSON.stringify({ id: r.id, occurredAt: r.occurred_at, orgId: r.org_id, projectId: r.project_id, projectKey: r.project_key, taskId: r.task_id, taskKey: r.task_key, actorId: r.actor_id, type: r.type, data: r.data });
        // Respect backpressure: wait for the socket to drain before writing more.
        if (!res.write(`${line}\n`)) await new Promise((resolve) => res.once("drain", resolve));
      }
      total += rows.length;
      if (rows.length < PAGE) break;
      const last = rows[rows.length - 1];
      after = { at: last.occurred_at, id: last.id };
    }
    deps.logger.info({ requestId: req.id, orgId: ctx.user.orgId, events: total }, "activity export");
    res.end();
  },
});
