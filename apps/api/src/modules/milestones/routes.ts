import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { milestonesController } from "./controller.js";

export function milestoneRoutes(deps: Deps): Router {
  const c = milestonesController(deps);
  return Router()
    .get("/projects/:projectId/milestones", requireOrg(), c.list)
    .post("/projects/:projectId/milestones", requireOrg(), c.create)
    .patch("/milestones/:id", requireOrg(), c.update)
    .delete("/milestones/:id", requireOrg(), c.remove);
}
