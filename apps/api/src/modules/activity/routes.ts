import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { activityController } from "./controller.js";

export function activityRoutes(deps: Deps): Router {
  const c = activityController(deps);
  return Router().get("/activity", requireOrg(), c.list);
}
