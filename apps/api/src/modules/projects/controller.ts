import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { createProjectBody, listProjectsQuery, updateProjectBody } from "./schemas.js";
import * as service from "./service.js";

type IdParams = { id: string };

export const projectsController = ({ db }: Deps) => ({
  list: async (req: Request, res: Response) => res.json(await service.listProjects(ctxOf(req, db), parse(listProjectsQuery, req.query))),
  get: async (req: Request<IdParams>, res: Response) => res.json({ data: await service.getProject(ctxOf(req, db), req.params.id) }),
  create: async (req: Request, res: Response) => {
    const body = parse(createProjectBody, req.body);
    const project = await service.createProject(ctxOf(req, db), body);
    res.status(201).location(`/api/v1/projects/${project.id}`).json({ data: project });
  },
  update: async (req: Request<IdParams>, res: Response) => {
    const body = parse(updateProjectBody, req.body);
    res.json({ data: await service.updateProject(ctxOf(req, db), req.params.id, body) });
  },
  archive: async (req: Request<IdParams>, res: Response) => {
    await service.archiveProject(ctxOf(req, db), req.params.id);
    res.status(204).end();
  },
});
