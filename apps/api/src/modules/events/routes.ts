/**
 * Live updates over Server-Sent Events: GET /api/v1/events.
 *
 * A browser gets hints for its own organization and for itself only (the
 * channels are chosen here from the verified token, never from the request).
 * Hints carry ids, not content; the page re-fetches through the API. The
 * stream ends when the access token expires or the session is revoked, so a
 * signed-out or demoted user stops receiving even hints; the client then
 * reconnects with a fresh token.
 */
import { Router, type Request, type Response } from "express";
import { AppError } from "../../lib/errors.js";
import { orgUser, requireOrg } from "../../middleware/auth.js";
import { findLiveSession } from "../auth/repository.js";
import { unreadCount } from "../../jobs/processors/events.js";
import { orgChannel, userChannel, type Hint } from "../../realtime/hub.js";
import type { Deps } from "../../types.js";

const HEARTBEAT_MS = 25_000;
const SESSION_CHECK_MS = 60_000;
const MAX_STREAMS_PER_USER = 5;

export function eventRoutes(deps: Deps): Router {
  const open = new Map<string, number>();
  const heartbeatMs = deps.config.NODE_ENV === "test" ? 200 : HEARTBEAT_MS;

  const stream = async (req: Request, res: Response) => {
    if (!deps.hub) throw new AppError("UNAVAILABLE", "Live updates are switched off.");
    const user = orgUser(req);
    if ((open.get(user.id) ?? 0) >= MAX_STREAMS_PER_USER) {
      throw new AppError("RATE_LIMITED", "Too many live connections. Close a tab and try again.", undefined, { retryAfterSeconds: 30 });
    }
    open.set(user.id, (open.get(user.id) ?? 0) + 1);

    res.status(200).set({ "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    let closed = false;
    const timers: NodeJS.Timeout[] = [];
    let unsubscribe: () => void = () => undefined;
    const close = (reason?: string) => {
      if (closed) return;
      closed = true;
      timers.forEach(clearInterval);
      unsubscribe();
      const n = (open.get(user.id) ?? 1) - 1;
      if (n > 0) open.set(user.id, n);
      else open.delete(user.id);
      if (reason && !res.writableEnded) send("end", { reason });
      res.end();
    };
    req.on("close", () => close());
    const onStop = () => close("server restarting");
    deps.stopping?.addEventListener("abort", onStop, { once: true });
    req.on("close", () => deps.stopping?.removeEventListener("abort", onStop));

    unsubscribe = await deps.hub.subscribe([orgChannel(user.orgId), userChannel(user.id)], (_channel, hint: Hint) => {
      if (!closed) send("change", hint);
    });
    res.write("retry: 3000\n\n");
    send("ready", { unread: await unreadCount(deps.db, user.id) });

    timers.push(setInterval(() => res.write(": ping\n\n"), heartbeatMs));
    timers.push(
      setInterval(async () => {
        if (!(await findLiveSession(deps.db, req.sessionId!, user.id).catch(() => null))) close("session ended");
      }, SESSION_CHECK_MS),
    );
    const left = (req.tokenExpiresAt ?? Date.now()) - Date.now();
    timers.push(setTimeout(() => close("token expired"), Math.max(0, left)));
  };

  return Router().get("/events", requireOrg(), stream);
}
