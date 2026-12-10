import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { assistantController } from "./controller.js";

export function assistantRoutes(deps: Deps): Router {
  const c = assistantController(deps);
  return Router()
    .post("/projects/:projectId/assistant/answers", requireOrg(), c.ask)
    .post("/assistant/answers/:id/feedback", requireOrg(), c.feedback)
    .post("/assistant/actions/:id/confirm", requireOrg(), c.confirmAction)
    .post("/assistant/actions/:id/reject", requireOrg(), c.rejectAction)
    .post("/assistant/actions/:id/undo", requireOrg(), c.undoAction)
    .get("/assistant/actions", requireOrg(), c.listActions)
    .get("/assistant/tools", requireOrg(), c.listTools);
}
