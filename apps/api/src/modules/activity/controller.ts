import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { activityQuery } from "./schemas.js";
import * as service from "./service.js";

export const activityController = ({ db }: Deps) => ({
  list: async (req: Request, res: Response) => {
    res.json(await service.getActivity(ctxOf(req, db), parse(activityQuery, req.query)));
  },
});
