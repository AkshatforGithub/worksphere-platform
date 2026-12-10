import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { createInvitationBody } from "./schemas.js";
import * as service from "./service.js";

export const invitationsController = ({ db }: Deps) => ({
  list: async (req: Request, res: Response) => res.json({ data: await service.listInvitations(ctxOf(req, db)) }),
  create: async (req: Request, res: Response) => {
    const body = parse(createInvitationBody, req.body);
    res.status(201).json({ data: await service.inviteMember(ctxOf(req, db), body) });
  },
  revoke: async (req: Request<{ id: string }>, res: Response) => {
    res.json({ data: await service.revokeInvitation(ctxOf(req, db), req.params.id) });
  },
});
