import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { projectsController } from "./controller.js";

export function projectRoutes(deps: Deps): Router {
  const c = projectsController(deps);
  return Router()
    .use("/projects", requireOrg())
    .get("/projects", c.list)
    .post("/projects", c.create)
    .get("/projects/:id", c.get)
    .patch("/projects/:id", c.update)
    .delete("/projects/:id", c.archive);
}
