import { Router, type RequestHandler } from "express";
import type { Deps } from "../../types.js";
import { authController } from "./controller.js";

/** `/auth/demo-session` is public; `/me` sits behind `authenticate`. */
export function publicAuthRoutes(deps: Deps): Router {
  return Router().post("/auth/demo-session", authController(deps).demoSession);
}
export function meRoutes(deps: Deps): Router {
  const me: RequestHandler = authController(deps).me;
  return Router().get("/me", me);
}
