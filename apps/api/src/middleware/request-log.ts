import type { RequestHandler } from "express";
import type { Logger } from "../lib/logger.js";

/** One structured log line per request, with the request id for correlation. */
export function requestLog(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const started = process.hrtime.bigint();
    res.on("finish", () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
      logger[level]({
        requestId: req.id,
        method: req.method,
        path: req.baseUrl + req.path,
        status: res.statusCode,
        durationMs: Math.round(ms),
        userId: req.auth?.id,
        orgId: req.auth?.orgId,
      }, "request");
    });
    next();
  };
}
