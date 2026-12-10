import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { updateOrgBody } from "./schemas.js";
import * as service from "./service.js";

export const organizationsController = ({ db }: Deps) => ({
  listAll: async (_req: Request, res: Response) => res.json({ data: await service.listOrganizations(db) }),
  current: async (req: Request, res: Response) => res.json({ data: await service.getCurrentOrganization(ctxOf(req, db)) }),
  rename: async (req: Request, res: Response) => {
    const { name } = parse(updateOrgBody, req.body);
    res.json({ data: await service.renameOrganization(ctxOf(req, db), name) });
  },
  members: async (req: Request, res: Response) => res.json({ data: await service.listMembers(ctxOf(req, db)) }),
});
