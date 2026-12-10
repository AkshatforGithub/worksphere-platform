import type { Request, Response } from "express";
import { AppError } from "../../lib/errors.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { demoSessionBody } from "./schemas.js";
import * as service from "./service.js";

export const authController = ({ db, config }: Deps) => ({
  demoSession: async (req: Request, res: Response) => {
    if (config.DEMO_LOGIN !== "true") throw new AppError("NOT_FOUND", "Demo sign-in is turned off.");
    const { email } = parse(demoSessionBody, req.body);
    res.status(201).json({ data: await service.createDemoSession(db, config.SESSION_SECRET, email) });
  },
  me: (req: Request, res: Response) => {
    res.json({ data: req.auth });
  },
});
