/** A person's own notifications. Nobody can read or mark anyone else's: every query filters on the caller. */
import { sql } from "drizzle-orm";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { orgUser, requireOrg } from "../../middleware/auth.js";
import { parse } from "../../middleware/validate.js";
import { unreadCount } from "../../jobs/processors/events.js";
import { publish, userChannel } from "../../realtime/hub.js";
import type { Deps } from "../../types.js";

const listQuery = z.object({ unread: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();
const readBody = z
  .object({ ids: z.array(z.string().min(1).max(64)).min(1).max(100).optional(), all: z.literal(true).optional() })
  .strict()
  .refine((b) => Boolean(b.ids) !== Boolean(b.all), { message: "Send either ids or all: true." });

type Row = { id: string; type: string; title: string; body: string; project_id: string | null; task_id: string | null; read_at: Date | null; created_at: Date };

export function notificationRoutes(deps: Deps): Router {
  const list = async (req: Request, res: Response) => {
    const user = orgUser(req);
    const q = parse(listQuery, req.query);
    const { rows } = await deps.db.execute<Row>(sql`
      select id, type, title, body, project_id, task_id, read_at, created_at from notifications
       where user_id = ${user.id} and org_id = ${user.orgId} ${q.unread === "true" ? sql`and read_at is null` : sql``}
       order by created_at desc, id desc limit ${q.limit}`);
    res.json({
      data: rows.map((r) => ({ id: r.id, type: r.type, title: r.title, body: r.body, projectId: r.project_id, taskId: r.task_id, readAt: r.read_at, createdAt: r.created_at })),
      unread: await unreadCount(deps.db, user.id),
    });
  };

  const count = async (req: Request, res: Response) => {
    res.json({ data: { unread: await unreadCount(deps.db, orgUser(req).id) } });
  };

  const markRead = async (req: Request, res: Response) => {
    const user = orgUser(req);
    const body = parse(readBody, req.body ?? {});
    const { rowCount } = await deps.db.execute(sql`
      update notifications set read_at = now()
       where user_id = ${user.id} and org_id = ${user.orgId} and read_at is null
       ${body.ids ? sql`and id in (${sql.join(body.ids.map((i) => sql`${i}`), sql`, `)})` : sql``}`);
    const unread = await unreadCount(deps.db, user.id);
    if (deps.publisher) await publish(deps.publisher, userChannel(user.id), { type: "notification", unread }).catch(() => undefined);
    res.json({ data: { marked: rowCount ?? 0, unread } });
  };

  return Router()
    .get("/notifications", requireOrg(), list)
    .get("/notifications/unread-count", requireOrg(), count)
    .post("/notifications/read", requireOrg(), markRead);
}
