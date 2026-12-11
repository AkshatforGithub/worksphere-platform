import { Router, type Request, type Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { forbidden } from "../../lib/errors.js";
import { toPage } from "../../lib/pagination.js";
import { can } from "../../lib/permissions.js";
import { requireOrg } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { listAuditEvents } from "./repository.js";
import { listAuditQuery } from "./schemas.js";

/** The organization's audit log, newest first. Owners and auditors only. */
export function auditRoutes({ db }: Deps): Router {
  return Router().get("/audit-events", requireOrg(), async (req: Request, res: Response) => {
    const ctx = ctxOf(req, db);
    if (!can(ctx.user.role, "audit:view")) throw forbidden("Only owners and auditors can read the audit log.");
    const query = parse(listAuditQuery, req.query);
    const { rows, total } = await listAuditEvents(db, ctx.user.orgId, query);
    res.json(toPage(rows, total, query));
  });
}
