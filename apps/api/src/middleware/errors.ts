import type { ErrorRequestHandler, RequestHandler } from "express";
import { isUniqueViolation } from "../lib/db-errors.js";
import { AppError } from "../lib/errors.js";
import type { Logger } from "../lib/logger.js";

export const notFoundHandler: RequestHandler = (req) => {
  throw new AppError("NOT_FOUND", `No route for ${req.method} ${req.path}.`);
};

/**
 * One error format for every endpoint:
 *   { "error": { "code", "message", "details"?, "requestId" } }
 * Unexpected errors are logged with their stack and returned as a generic message.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    let error: AppError;
    if (err instanceof AppError) error = err;
    else if (err?.type === "entity.parse.failed") error = new AppError("VALIDATION", "The request body is not valid JSON.");
    else if (err?.type === "entity.too.large") error = new AppError("VALIDATION", "The request body is too large.");
    else if (isUniqueViolation(err)) error = new AppError("CONFLICT", "That conflicts with an existing record.");
    else {
      logger.error({ requestId: req.id, err }, "unhandled error");
      error = new AppError("INTERNAL", "Something went wrong on our side. Try again in a moment.");
    }
    if (res.headersSent) return res.end();
    if (error.hints?.retryAfterSeconds) res.set("retry-after", String(error.hints.retryAfterSeconds));
    res.status(error.status).json({
      error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}), requestId: req.id },
    });
  };
}
