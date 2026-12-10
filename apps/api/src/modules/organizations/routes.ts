import { Router } from "express";
import { requireOrg, requirePlatformAdmin } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { organizationsController } from "./controller.js";

export function organizationRoutes(deps: Deps): Router {
  const c = organizationsController(deps);
  return Router()
    .get("/organizations", requirePlatformAdmin(), c.listAll)
    .get("/organizations/current", requireOrg(), c.current)
    .patch("/organizations/current", requireOrg(), c.rename)
    .get("/members", requireOrg(), c.members);
}
