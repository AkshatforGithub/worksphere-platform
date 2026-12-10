import { Router } from "express";
import { requireOrg } from "../../middleware/auth.js";
import type { Deps } from "../../types.js";
import { teamsController } from "./controller.js";

export function teamRoutes(deps: Deps): Router {
  const c = teamsController(deps);
  return Router()
    .use("/teams", requireOrg())
    .get("/teams", c.list)
    .post("/teams", c.create)
    .get("/teams/:id", c.get)
    .patch("/teams/:id", c.rename)
    .delete("/teams/:id", c.remove)
    .put("/teams/:id/members/:userId", c.addMember)
    .delete("/teams/:id/members/:userId", c.removeMember);
}
