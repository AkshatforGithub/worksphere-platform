import type { Request, Response } from "express";
import { AppError } from "../../lib/errors.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { demoSessionBody } from "./schemas.js";
import { listDemoAccounts } from "./repository.js";
import * as service from "./service.js";

export const authController = ({ db, config }: Deps) => ({
  demoSession: async (req: Request, res: Response) => {
    if (config.DEMO_LOGIN !== "true") throw new AppError("NOT_FOUND", "Demo sign-in is turned off.");
    const { email } = parse(demoSessionBody, req.body);
    res.status(201).json({ data: await service.createDemoSession(db, config.SESSION_SECRET, email, req.id) });
  },
  demoAccounts: async (_req: Request, res: Response) => {
    if (config.DEMO_LOGIN !== "true") throw new AppError("NOT_FOUND", "Demo sign-in is turned off.");
    const rows = await listDemoAccounts(db);
    res.json({ data: rows.map((r) => ({ email: r.email, name: r.name, role: r.isPlatformAdmin ? "platform_admin" : r.role })) });
  },
  /** The caller plus the features this deployment has switched on. */
  me: (req: Request, res: Response) => {
    const assistant = config.AI_PROVIDER !== "off";
    res.json({
      data: {
        ...req.auth,
        features: { assistant, assistantModel: !assistant ? null : config.AI_PROVIDER === "fake" ? "demo model with fixed answers" : `model ${config.AI_MODEL}` },
      },
    });
  },
});
