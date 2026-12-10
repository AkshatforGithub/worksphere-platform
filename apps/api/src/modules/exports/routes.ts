import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { exportsController } from "./controller.js";

export function exportRoutes(deps: Deps): Router {
  return Router().get("/exports/activity", requireOrg(), exportsController(deps).activity);
}
