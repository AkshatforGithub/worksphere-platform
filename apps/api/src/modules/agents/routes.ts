import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { ctxOf } from "../../lib/context.js";
import { enforce } from "../../lib/rate-limit.js";
import { requireOrg } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { approveRun, cancelRun, getRun, listRuns, startRun } from "./service.js";

const startBody = z.object({ goal: z.string().trim().max(300).default("") }).strict();
const approveBody = z.object({ version: z.number().int().positive(), actionIds: z.array(z.string().regex(/^a\d{1,2}$/)).min(1).max(20) }).strict();
const cancelBody = z.object({ version: z.number().int().positive() }).strict();

export function agentRoutes(deps: Deps): Router {
  const start = async (req: Request, res: Response) => {
    const ctx = ctxOf(req, deps.db);
    const body = parse(startBody, req.body ?? {});
    enforce(deps.rateLimiter!, `agent:minute:${ctx.user.id}`, { limit: 3, windowMs: 60_000 }, "You're starting runs quickly. Wait a moment and try again.");
    res.status(202).json({ data: await startRun(deps, ctx, String(req.params.projectId), body.goal) });
  };
  return Router()
    .post("/projects/:projectId/agent-runs", requireOrg(), start)
    .get("/projects/:projectId/agent-runs", requireOrg(), async (req, res) => {
      res.json({ data: await listRuns(ctxOf(req, deps.db), String(req.params.projectId)) });
    })
    .get("/agent-runs/:id", requireOrg(), async (req, res) => {
      res.json({ data: await getRun(ctxOf(req, deps.db), String(req.params.id)) });
    })
    .post("/agent-runs/:id/approve", requireOrg(), async (req, res) => {
      res.json({ data: await approveRun(deps, ctxOf(req, deps.db), String(req.params.id), parse(approveBody, req.body ?? {})) });
    })
    .post("/agent-runs/:id/cancel", requireOrg(), async (req, res) => {
      res.json({ data: await cancelRun(ctxOf(req, deps.db), String(req.params.id), parse(cancelBody, req.body ?? {})) });
    });
}
