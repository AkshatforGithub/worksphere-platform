import type { Request, Response } from "express";
import { z } from "zod";
import { createAnalyticsClient, type AnalyticsClient } from "../../lib/analytics-client.js";
import { forbidden } from "../../lib/errors.js";
import { can } from "../../lib/permissions.js";
import { enforce } from "../../lib/rate-limit.js";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { getProject } from "../projects/service.js";

const day = z.iso.date();
const asOfQuery = z.object({ asOf: day.optional() }).strict();
const cycleQuery = z.object({ asOf: day.optional(), windowDays: z.coerce.number().int().min(7).max(365).optional() }).strict();
const workloadQuery = z.object({ asOf: day.optional(), projectId: z.string().min(1).max(64).optional() }).strict();
const briefingBody = z.object({ focus: z.string().trim().max(300).optional() }).strict();

/**
 * Analytics routes. This API checks who may see what (and that the project is
 * theirs) before asking the analytics service, which checks again on its side.
 */
export const analyticsController = (deps: Deps) => {
  const client: AnalyticsClient = deps.analytics ?? createAnalyticsClient(deps.config, deps.logger);

  const forProject = (path: string, schema: z.ZodType<Record<string, string | number | undefined>>) => async (req: Request, res: Response) => {
    const ctx = ctxOf(req, deps.db);
    const q = parse(schema, req.query);
    const project = await getProject(ctx, String(req.params.projectId));
    const data = await client.call({
      method: "GET",
      path: `/v1/projects/${encodeURIComponent(project.id)}/${path}`,
      user: ctx.user,
      requestId: String(req.id),
      query: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, v === undefined ? undefined : String(v)])),
    });
    res.json({ data });
  };

  return {
    health: forProject("health", asOfQuery),
    delivery: forProject("delivery", asOfQuery),
    cycleTime: forProject("cycle-time", cycleQuery),

    workload: async (req: Request, res: Response) => {
      const ctx = ctxOf(req, deps.db);
      if (!can(ctx.user.role, "analytics:workload")) throw forbidden("Only owners and project managers can see workload across people.");
      const q = parse(workloadQuery, req.query);
      if (q.projectId) await getProject(ctx, q.projectId);
      const data = await client.call({ method: "GET", path: "/v1/workload", user: ctx.user, requestId: String(req.id), query: q });
      res.json({ data });
    },

    briefing: async (req: Request, res: Response) => {
      const ctx = ctxOf(req, deps.db);
      const body = parse(briefingBody, req.body ?? {});
      const project = await getProject(ctx, String(req.params.projectId));
      enforce(deps.rateLimiter!, `briefing:minute:${ctx.user.id}`, { limit: deps.config.AI_RATE_LIMIT_PER_MINUTE, windowMs: 60_000 }, "You're asking for briefings quickly. Wait a moment and try again.");
      const data = await client.call({
        method: "POST",
        path: `/v1/projects/${encodeURIComponent(project.id)}/briefing`,
        user: ctx.user,
        requestId: String(req.id),
        body: body.focus ? { focus: body.focus } : {},
        timeoutMs: deps.config.ANALYTICS_BRIEFING_TIMEOUT_MS,
      });
      res.json({ data });
    },
  };
};
