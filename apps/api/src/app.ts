import { sql } from "drizzle-orm";
import { buildOpenApi, SWAGGER_HTML } from "./docs/openapi.js";
import express, { Router, type Express } from "express";
import helmet from "helmet";
import { MemoryRateLimiter } from "./lib/rate-limit.js";
import { authenticate } from "./middleware/auth.js";
import { readOnlyGuard } from "./middleware/read-only.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import { requestId } from "./middleware/request-id.js";
import { requestLog } from "./middleware/request-log.js";
import { activityRoutes } from "./modules/activity/routes.js";
import { assistantRoutes } from "./modules/assistant/routes.js";
import { meRoutes, publicAuthRoutes } from "./modules/auth/routes.js";
import { exportRoutes } from "./modules/exports/routes.js";
import { analyticsRoutes } from "./modules/analytics/routes.js";
import { commentRoutes } from "./modules/comments/routes.js";
import { invitationRoutes } from "./modules/invitations/routes.js";
import { milestoneRoutes } from "./modules/milestones/routes.js";
import { organizationRoutes } from "./modules/organizations/routes.js";
import { overviewRoutes } from "./modules/overview/routes.js";
import { projectRoutes } from "./modules/projects/routes.js";
import { taskRoutes } from "./modules/tasks/routes.js";
import { teamRoutes } from "./modules/teams/routes.js";
import { agentRoutes } from "./modules/agents/routes.js";
import { eventRoutes } from "./modules/events/routes.js";
import { jobRoutes } from "./modules/jobs/routes.js";
import { notificationRoutes } from "./modules/notifications/routes.js";
import type { Deps } from "./types.js";
import { LocalStore, storageFromConfig } from "./integrations/storage.js";
import { attachmentRoutes } from "./modules/attachments/routes.js";
import { localStorageRoutes } from "./modules/attachments/local-routes.js";
import { calendarRoutes } from "./modules/calendar/routes.js";
import { integrationRoutes } from "./modules/integrations/routes.js";
import { mcpRoutes } from "./modules/mcp/server.js";
import { webhookRoutes } from "./modules/webhooks/routes.js";
import { auditRoutes } from "./modules/audit/routes.js";
import { workflowRoutes } from "./modules/workflows/routes.js";

export function createApp(deps: Deps): Express {
  const app = express();
  app.disable("x-powered-by");
  // Which proxies may set X-Forwarded-For; by default only local ones (the web server).
  app.set("trust proxy", /^\d+$/.test(deps.config.TRUST_PROXY) ? Number(deps.config.TRUST_PROXY) : deps.config.TRUST_PROXY.split(",").map((s) => s.trim()));
  deps = { ...deps, rateLimiter: deps.rateLimiter ?? new MemoryRateLimiter(), storage: deps.storage !== undefined ? deps.storage : storageFromConfig(deps.config) };
  app.use(helmet());
  app.use(requestId);
  app.use(requestLog(deps.logger));
  app.use(cors(deps.config.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)));
  // Raw bodies, before the JSON parser: signed uploads (local storage) and signed webhooks.
  if (deps.storage instanceof LocalStore) app.use("/storage/local", localStorageRoutes(deps.storage, deps.config.ATTACHMENT_MAX_BYTES));
  app.use("/api/v1", webhookRoutes(deps));
  app.use(express.json({ limit: "100kb" }));

  // Liveness: the process is up. Readiness: it can reach the database.
  app.get("/health", (_req, res) => void res.json({ status: "ok" }));
  app.get("/ready", async (_req, res) => {
    try {
      await deps.db.execute(sql`select 1`);
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "not_ready" });
    }
  });

  // API description (OpenAPI 3.1) and a Swagger UI page for it.
  const spec = buildOpenApi(deps.config.PUBLIC_API_URL);
  app.get("/api/v1/openapi.json", (_req, res) => void res.json(spec));
  app.get("/api/docs", (_req, res) => {
    res.set("content-security-policy", "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data:; connect-src 'self'");
    res.type("html").send(SWAGGER_HTML);
  });

  const v1 = Router();
  v1.use(publicAuthRoutes(deps));
  // Authenticated by their own credentials: a calendar link, a personal access token.
  v1.use(calendarRoutes(deps));
  v1.use(mcpRoutes(deps));
  v1.use(authenticate(deps));
  v1.use(readOnlyGuard());
  for (const routes of [meRoutes, organizationRoutes, invitationRoutes, teamRoutes, projectRoutes, milestoneRoutes, taskRoutes, commentRoutes, attachmentRoutes, activityRoutes, overviewRoutes, assistantRoutes, exportRoutes, analyticsRoutes, eventRoutes, notificationRoutes, jobRoutes, agentRoutes, integrationRoutes, workflowRoutes, auditRoutes]) {
    v1.use(routes(deps));
  }
  app.use("/api/v1", v1);

  app.use(notFoundHandler);
  app.use(errorHandler(deps.logger));
  return app;
}

/** Minimal CORS for the listed browser origins; server-to-server calls don't need it. */
function cors(origins: string[]): express.RequestHandler {
  return (req, res, next) => {
    const origin = req.get("origin");
    if (origin && origins.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-allow-headers", "authorization, content-type, x-request-id, mcp-protocol-version");
      res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE");
      res.setHeader("access-control-expose-headers", "x-request-id, location");
    }
    if (req.method === "OPTIONS") return void res.status(204).end();
    next();
  };
}
