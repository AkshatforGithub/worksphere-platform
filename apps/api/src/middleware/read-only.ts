import type { RequestHandler } from "express";
import { forbidden } from "../lib/errors.js";

/**
 * Writes an auditor may still make: ending their own sessions, marking their
 * notifications read, and their own email preference. Paths are relative to /api/v1.
 */
const AUDITOR_WRITES: readonly [method: string, path: RegExp][] = [
  ["POST", /^\/auth\/logout$/],
  ["POST", /^\/auth\/logout-all$/],
  ["DELETE", /^\/auth\/sessions\/[^/]+$/],
  ["POST", /^\/notifications\/read$/],
  ["PATCH", /^\/me\/preferences$/],
];

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Auditors are read-only. This guard runs before every authenticated route, so
 * the rule holds even for a route whose service forgets a permission check.
 */
export function readOnlyGuard(): RequestHandler {
  return (req, _res, next) => {
    if (req.auth?.role !== "auditor" || SAFE_METHODS.has(req.method)) return next();
    if (AUDITOR_WRITES.some(([method, path]) => method === req.method && path.test(req.path))) return next();
    throw forbidden("Auditors have read-only access.");
  };
}
