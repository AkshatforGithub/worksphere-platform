import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { tasksController } from "./controller.js";

export function taskRoutes(deps: Deps): Router {
  const c = tasksController(deps);
  return Router()
    .get("/projects/:projectId/tasks", requireOrg(), c.listForProject)
    .post("/projects/:projectId/tasks", requireOrg(), c.create)
    .get("/tasks", requireOrg(), c.listForOrg)
    .get("/tasks/:id", requireOrg(), c.get)
    .patch("/tasks/:id", requireOrg(), c.update)
    .delete("/tasks/:id", requireOrg(), c.remove);
}
