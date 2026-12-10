import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { commentBody } from "./schemas.js";
import * as service from "./service.js";

export const commentsController = ({ db }: Deps) => ({
  list: async (req: Request<{ taskId: string }>, res: Response) => res.json({ data: await service.listComments(ctxOf(req, db), req.params.taskId) }),
  create: async (req: Request<{ taskId: string }>, res: Response) => {
    const { body } = parse(commentBody, req.body);
    res.status(201).json({ data: await service.addComment(ctxOf(req, db), req.params.taskId, body) });
  },
  update: async (req: Request<{ id: string }>, res: Response) => {
    const { body } = parse(commentBody, req.body);
    res.json({ data: await service.editComment(ctxOf(req, db), req.params.id, body) });
  },
  remove: async (req: Request<{ id: string }>, res: Response) => {
    await service.deleteComment(ctxOf(req, db), req.params.id);
    res.status(204).end();
  },
});
