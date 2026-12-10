import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { teamBody } from "./schemas.js";
import * as service from "./service.js";

type IdParams = { id: string };
type MemberParams = { id: string; userId: string };

export const teamsController = ({ db }: Deps) => ({
  list: async (req: Request, res: Response) => res.json({ data: await service.listTeams(ctxOf(req, db)) }),
  get: async (req: Request<IdParams>, res: Response) => res.json({ data: await service.getTeam(ctxOf(req, db), req.params.id) }),
  create: async (req: Request, res: Response) => {
    const { name } = parse(teamBody, req.body);
    res.status(201).json({ data: await service.createTeam(ctxOf(req, db), name) });
  },
  rename: async (req: Request<IdParams>, res: Response) => {
    const { name } = parse(teamBody, req.body);
    res.json({ data: await service.renameTeam(ctxOf(req, db), req.params.id, name) });
  },
  remove: async (req: Request<IdParams>, res: Response) => {
    await service.deleteTeam(ctxOf(req, db), req.params.id);
    res.status(204).end();
  },
  addMember: async (req: Request<MemberParams>, res: Response) =>
    res.json({ data: await service.addMember(ctxOf(req, db), req.params.id, req.params.userId) }),
  removeMember: async (req: Request<MemberParams>, res: Response) => {
    await service.removeMember(ctxOf(req, db), req.params.id, req.params.userId);
    res.status(204).end();
  },
});
