import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { commentsController } from "./controller.js";

export function commentRoutes(deps: Deps): Router {
  const c = commentsController(deps);
  return Router()
    .get("/tasks/:taskId/comments", requireOrg(), c.list)
    .post("/tasks/:taskId/comments", requireOrg(), c.create)
    .patch("/comments/:id", requireOrg(), c.update)
    .delete("/comments/:id", requireOrg(), c.remove);
}
