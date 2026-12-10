import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { createMilestoneBody, updateMilestoneBody } from "./schemas.js";
import * as service from "./service.js";

export const milestonesController = ({ db }: Deps) => ({
  list: async (req: Request<{ projectId: string }>, res: Response) =>
    res.json({ data: await service.listMilestones(ctxOf(req, db), req.params.projectId) }),
  create: async (req: Request<{ projectId: string }>, res: Response) => {
    const body = parse(createMilestoneBody, req.body);
    res.status(201).json({ data: await service.createMilestone(ctxOf(req, db), req.params.projectId, body) });
  },
  update: async (req: Request<{ id: string }>, res: Response) => {
    const body = parse(updateMilestoneBody, req.body);
    res.json({ data: await service.updateMilestone(ctxOf(req, db), req.params.id, body) });
  },
  remove: async (req: Request<{ id: string }>, res: Response) => {
    await service.deleteMilestone(ctxOf(req, db), req.params.id);
    res.status(204).end();
  },
});
