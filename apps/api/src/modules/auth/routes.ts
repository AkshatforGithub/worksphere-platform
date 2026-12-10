import { Router } from "express";
import type { Deps } from "../../types.js";
import { authController } from "./controller.js";

/** Before `authenticate`: sign-in, token refresh and the demo account list. */
export function publicAuthRoutes(deps: Deps): Router {
  const c = authController(deps);
  return Router().post("/auth/login", c.login).post("/auth/refresh", c.refresh).get("/auth/demo-accounts", c.demoAccounts);
}

/** After `authenticate`: the caller and their sessions. */
export function meRoutes(deps: Deps): Router {
  const c = authController(deps);
  return Router()
    .get("/me", c.me)
    .post("/auth/logout", c.logout)
    .post("/auth/logout-all", c.logoutEverywhere)
    .get("/auth/sessions", c.sessions)
    .delete("/auth/sessions/:id", c.endSession);
}
