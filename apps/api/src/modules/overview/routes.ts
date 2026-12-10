import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { overviewController } from "./controller.js";

export function overviewRoutes(deps: Deps): Router {
  return Router().get("/overview", requireOrg(), overviewController(deps).get);
}
