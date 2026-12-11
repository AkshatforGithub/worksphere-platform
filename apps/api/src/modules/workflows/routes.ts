import { Router, type Request, type Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { requireOrg } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { createRuleBody, updateRuleBody } from "./schemas.js";
import * as service from "./service.js";

/** Anyone in the organization can read a project's rules; owners and project managers change them. */
export function workflowRoutes({ db }: Deps): Router {
  return Router()
    .get("/projects/:projectId/workflow-rules", requireOrg(), async (req: Request<{ projectId: string }>, res: Response) => {
      res.json({ data: await service.listRules(ctxOf(req, db), req.params.projectId) });
    })
    .post("/projects/:projectId/workflow-rules", requireOrg(), async (req: Request<{ projectId: string }>, res: Response) => {
      const body = parse(createRuleBody, req.body);
      res.status(201).json({ data: await service.createRule(ctxOf(req, db), req.params.projectId, body) });
    })
    .get("/workflow-rules/:id", requireOrg(), async (req: Request<{ id: string }>, res: Response) => {
      res.json({ data: await service.getRule(ctxOf(req, db), req.params.id) });
    })
    .patch("/workflow-rules/:id", requireOrg(), async (req: Request<{ id: string }>, res: Response) => {
      const body = parse(updateRuleBody, req.body);
      res.json({ data: await service.updateRule(ctxOf(req, db), req.params.id, body) });
    })
    .delete("/workflow-rules/:id", requireOrg(), async (req: Request<{ id: string }>, res: Response) => {
      await service.deleteRule(ctxOf(req, db), req.params.id);
      res.status(204).end();
    })
    .get("/workflow-rules/:id/runs", requireOrg(), async (req: Request<{ id: string }>, res: Response) => {
      res.json({ data: await service.listRuns(ctxOf(req, db), req.params.id) });
    });
}
