import type { Request, Response } from "express";
import { DEMO_PASSWORD } from "../../db/seed.js";
import { AppError } from "../../lib/errors.js";
import { enforce, type RateLimiter } from "../../lib/rate-limit.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { listDemoAccounts, listLiveSessions } from "./repository.js";
import { loginBody, refreshBody } from "./schemas.js";
import * as service from "./service.js";

const MINUTE = 60_000;
const clientOf = (req: Request): service.ClientInfo => ({ ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null, requestId: req.id });

export const authController = ({ db, config, rateLimiter, queues, hub }: Deps) => {
  const limiter = rateLimiter as RateLimiter;
  return {
    login: async (req: Request, res: Response) => {
      const { email, password } = parse(loginBody, req.body);
      // Per account and per address: slows password guessing without letting one address lock everyone out.
      enforce(limiter, `login:email:${email}`, { limit: 10, windowMs: 15 * MINUTE }, "Too many sign-in attempts for this account. Try again later.");
      enforce(limiter, `login:ip:${req.ip}`, { limit: 50, windowMs: 15 * MINUTE }, "Too many sign-in attempts. Try again later.");
      const result = await service.login(db, config, email, password, clientOf(req));
      limiter.reset(`login:email:${email}`);
      res.status(201).set("cache-control", "no-store").json({ data: result });
    },
    refresh: async (req: Request, res: Response) => {
      const { refreshToken } = parse(refreshBody, req.body);
      enforce(limiter, `refresh:ip:${req.ip}`, { limit: 120, windowMs: MINUTE }, "Too many requests. Try again shortly.");
      res.status(201).set("cache-control", "no-store").json({ data: await service.refresh(db, config, refreshToken, clientOf(req)) });
    },
    logout: async (req: Request, res: Response) => {
      await service.logout(db, req.auth!, req.sessionId!, req.id);
      res.status(204).end();
    },
    logoutEverywhere: async (req: Request, res: Response) => {
      res.json({ data: { endedSessions: await service.logoutEverywhere(db, req.auth!, req.id) } });
    },
    sessions: async (req: Request, res: Response) => {
      const rows = await listLiveSessions(db, req.auth!.id);
      res.json({ data: rows.map((s) => ({ ...s, current: s.id === req.sessionId })) });
    },
    endSession: async (req: Request<{ id: string }>, res: Response) => {
      await service.endOwnSession(db, req.auth!, req.params.id, req.id);
      res.status(204).end();
    },
    /** MOCK: demo mode lists the synthetic accounts and their shared password for the sign-in page. */
    demoAccounts: async (_req: Request, res: Response) => {
      if (config.DEMO_LOGIN !== "true") throw new AppError("NOT_FOUND", "Demo accounts are turned off.");
      const rows = await listDemoAccounts(db);
      res.json({
        data: rows.map((r) => ({ email: r.email, name: r.name, role: r.isPlatformAdmin ? "platform_admin" : r.role })),
        meta: { password: DEMO_PASSWORD },
      });
    },
    /** The caller plus the features this deployment has switched on. */
    me: (req: Request, res: Response) => {
      const assistant = config.AI_PROVIDER !== "off";
      res.json({
        data: {
          ...req.auth,
          sessionId: req.sessionId,
          features: {
            assistant,
            assistantModel: !assistant ? null : config.AI_PROVIDER === "fake" ? "demo model with fixed answers" : `model ${config.AI_MODEL}`,
            analytics: config.ANALYTICS_URL !== "",
            realtime: Boolean(hub),
            agents: queues && config.AI_AGENTS.trim() ? config.AI_AGENTS.split(",").map((a) => a.trim()).filter(Boolean) : [],
          },
        },
      });
    },
  };
};
