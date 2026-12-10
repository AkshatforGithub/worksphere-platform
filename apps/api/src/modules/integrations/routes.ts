import { Router, type Request, type Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { requireOrg } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { createTokenBody, preferencesBody } from "./schemas.js";
import * as service from "./service.js";

export function integrationRoutes(deps: Deps): Router {
  const { db, config } = deps;
  const noStore = (res: Response) => res.set("cache-control", "no-store");
  return Router()
    .get("/me/integrations", requireOrg(), async (req: Request, res: Response) => res.json({ data: await service.overview(ctxOf(req, db), config) }))
    .patch("/me/preferences", requireOrg(), async (req: Request, res: Response) => res.json({ data: await service.setPreferences(ctxOf(req, db), parse(preferencesBody, req.body)) }))
    .post("/me/calendar-feed", requireOrg(), async (req: Request, res: Response) => noStore(res).status(201).json({ data: await service.rotateCalendarFeed(ctxOf(req, db), config) }))
    .delete("/me/calendar-feed", requireOrg(), async (req: Request, res: Response) => {
      await service.revokeCalendarFeed(ctxOf(req, db));
      res.status(204).end();
    })
    .get("/me/api-tokens", requireOrg(), async (req: Request, res: Response) => res.json({ data: await service.listTokens(ctxOf(req, db)) }))
    .post("/me/api-tokens", requireOrg(), async (req: Request, res: Response) =>
      noStore(res).status(201).json({ data: await service.createToken(ctxOf(req, db), parse(createTokenBody(config.API_TOKEN_MAX_DAYS), req.body)) }),
    )
    .delete("/me/api-tokens/:id", requireOrg(), async (req: Request<{ id: string }>, res: Response) => {
      await service.revokeToken(ctxOf(req, db), req.params.id);
      res.status(204).end();
    });
}
