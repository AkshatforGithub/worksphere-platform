import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import type { Deps } from "../../types.js";
import * as service from "./service.js";

export const overviewController = ({ db }: Deps) => ({
  get: async (req: Request, res: Response) => res.json({ data: await service.getOverview(ctxOf(req, db)) }),
});
