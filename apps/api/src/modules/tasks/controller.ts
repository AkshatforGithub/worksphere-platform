import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { createTaskBody, listTasksQuery, updateTaskBody } from "./schemas.js";
import * as service from "./service.js";

export const tasksController = ({ db }: Deps) => ({
  listForProject: async (req: Request<{ projectId: string }>, res: Response) =>
    res.json(await service.listProjectTasks(ctxOf(req, db), req.params.projectId, parse(listTasksQuery, req.query))),
  listForOrg: async (req: Request, res: Response) => res.json(await service.listOrgTasks(ctxOf(req, db), parse(listTasksQuery, req.query))),
  get: async (req: Request<{ id: string }>, res: Response) => res.json({ data: await service.getTask(ctxOf(req, db), req.params.id) }),
  create: async (req: Request<{ projectId: string }>, res: Response) => {
    const body = parse(createTaskBody, req.body);
    const task = await service.createTask(ctxOf(req, db), req.params.projectId, body);
    res.status(201).location(`/api/v1/tasks/${task.id}`).json({ data: task });
  },
  update: async (req: Request<{ id: string }>, res: Response) => {
    const body = parse(updateTaskBody, req.body);
    res.json({ data: await service.updateTask(ctxOf(req, db), req.params.id, body) });
  },
  remove: async (req: Request<{ id: string }>, res: Response) => {
    await service.deleteTask(ctxOf(req, db), req.params.id);
    res.status(204).end();
  },
});
