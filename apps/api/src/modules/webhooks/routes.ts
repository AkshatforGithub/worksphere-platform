/**
 * Incoming webhooks. Mounted before the JSON body parser: the signature is
 * computed over the exact bytes received, so the body must stay raw until it
 * has been verified. No session: the signature is the authentication.
 */
import express, { Router } from "express";
import { AppError } from "../../lib/errors.js";
import type { Deps } from "../../types.js";
import { applyEmailEvent, emailEvent } from "./service.js";
import { verifySignature } from "./signature.js";

export function webhookRoutes(deps: Deps): Router {
  const { config, db, logger } = deps;
  return Router().post("/webhooks/email", express.raw({ type: () => true, limit: "256kb" }), async (req, res) => {
    if (!config.EMAIL_WEBHOOK_SECRET) throw new AppError("UNAVAILABLE", "Email webhooks are not configured.");
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    // Resend sends svix-* headers; the Standard Webhooks spec names them webhook-*.
    const header = (name: string) => req.get(`svix-${name}`) ?? req.get(`webhook-${name}`);
    const check = verifySignature(config.EMAIL_WEBHOOK_SECRET, { id: header("id"), timestamp: header("timestamp"), signature: header("signature") }, body, {
      toleranceSeconds: config.WEBHOOK_TOLERANCE_SECONDS,
    });
    if (!check.ok) {
      logger.warn({ requestId: req.id, reason: check.reason }, "email webhook refused");
      throw new AppError("UNAUTHENTICATED", "Webhook signature is not valid.");
    }
    let json: unknown;
    try {
      json = JSON.parse(body.toString("utf8"));
    } catch {
      throw new AppError("VALIDATION", "The request body is not valid JSON.");
    }
    const parsed = emailEvent.safeParse(json);
    if (!parsed.success) throw new AppError("VALIDATION", "Unrecognised webhook payload.");
    const result = await applyEmailEvent(db, logger, "resend", check.id, parsed.data);
    res.json({ received: true, ...result });
  });
}
