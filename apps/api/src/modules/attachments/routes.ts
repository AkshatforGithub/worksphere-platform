import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { attachmentsController } from "./controller.js";

export function attachmentRoutes(deps: Deps): Router {
  const c = attachmentsController(deps);
  return Router()
    .get("/tasks/:taskId/attachments", requireOrg(), c.list)
    .post("/tasks/:taskId/attachments", requireOrg(), c.start)
    .post("/attachments/:id/complete", requireOrg(), c.complete)
    .get("/attachments/:id/download", requireOrg(), c.download)
    .delete("/attachments/:id", requireOrg(), c.remove);
}
