import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { invitationsController } from "./controller.js";

export function invitationRoutes(deps: Deps): Router {
  const c = invitationsController(deps);
  return Router()
    .get("/invitations", requireOrg(), c.list)
    .post("/invitations", requireOrg(), c.create)
    .delete("/invitations/:id", requireOrg(), c.revoke);
}
