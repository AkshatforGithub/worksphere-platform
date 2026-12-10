import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { analyticsController } from "./controller.js";

export function analyticsRoutes(deps: Deps): Router {
  const c = analyticsController(deps);
  return Router()
    .get("/projects/:projectId/analytics/health", requireOrg(), c.health)
    .get("/projects/:projectId/analytics/delivery", requireOrg(), c.delivery)
    .get("/projects/:projectId/analytics/cycle-time", requireOrg(), c.cycleTime)
    .post("/projects/:projectId/analytics/briefing", requireOrg(), c.briefing)
    .get("/analytics/workload", requireOrg(), c.workload);
}
