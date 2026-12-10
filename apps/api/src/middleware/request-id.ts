import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";

const SAFE = /^[A-Za-z0-9._-]{8,64}$/;

/** Reuses a caller's X-Request-Id when it looks safe, otherwise makes one; echoes it back. */
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get("x-request-id");
  req.id = incoming && SAFE.test(incoming) ? incoming : randomUUID();
  res.setHeader("x-request-id", req.id);
  next();
};
