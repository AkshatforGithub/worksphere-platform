import type { Request } from "express";
import type { Db } from "../db/client.js";
import { orgUser } from "../middleware/auth.js";
import type { Ctx } from "../types.js";

export const ctxOf = (req: Request, db: Db): Ctx => ({ db, user: orgUser(req), requestId: req.id });
