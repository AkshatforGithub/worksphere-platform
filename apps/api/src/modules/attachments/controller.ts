import type { Request, Response } from "express";
import { ctxOf } from "../../lib/context.js";
import { enforce } from "../../lib/rate-limit.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { startUploadBody } from "./schemas.js";
import * as service from "./service.js";

export const attachmentsController = (deps: Deps) => {
  const store = () => service.requireStore(deps.storage);
  return {
    list: async (req: Request<{ taskId: string }>, res: Response) => res.json({ data: await service.listAttachments(ctxOf(req, deps.db), req.params.taskId) }),
    start: async (req: Request<{ taskId: string }>, res: Response) => {
      const s = store();
      const ctx = ctxOf(req, deps.db);
      enforce(deps.rateLimiter!, `uploads:${ctx.user.id}`, { limit: 30, windowMs: 60_000 }, "You're uploading quickly. Wait a moment and try again.");
      const body = parse(startUploadBody(deps.config.ATTACHMENT_MAX_BYTES), req.body);
      res.status(201).json({ data: await service.startUpload(ctx, s, req.params.taskId, body) });
    },
    complete: async (req: Request<{ id: string }>, res: Response) => res.json({ data: await service.completeUpload(ctxOf(req, deps.db), store(), req.params.id, deps.logger) }),
    download: async (req: Request<{ id: string }>, res: Response) => {
      res.set("cache-control", "no-store");
      res.json({ data: await service.downloadLink(ctxOf(req, deps.db), store(), req.params.id) });
    },
    remove: async (req: Request<{ id: string }>, res: Response) => {
      await service.deleteAttachment(ctxOf(req, deps.db), req.params.id);
      res.status(204).end();
    },
  };
};
