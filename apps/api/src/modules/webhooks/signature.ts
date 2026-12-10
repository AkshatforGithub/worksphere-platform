/**
 * Webhook signature check in the Standard Webhooks / Svix format, which Resend
 * uses for its delivery events:
 *
 *   signed content  = `${webhook-id}.${webhook-timestamp}.${raw body}`
 *   signature       = base64(HMAC-SHA256(secret, signed content)), sent as "v1,<sig>"
 *                     (several space-separated signatures during secret rotation)
 *   secret          = "whsec_" + base64(key bytes)
 *
 * The raw bytes are verified before any parsing, timestamps outside the
 * tolerance are refused (replay protection), and comparison is constant-time.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type SignatureHeaders = { id?: string; timestamp?: string; signature?: string };
export type SignatureResult = { ok: true; id: string; timestamp: number } | { ok: false; reason: "missing_headers" | "stale" | "bad_signature" };

export function signPayload(secret: string, id: string, timestamp: number, body: string | Buffer): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest("base64");
}

export function verifySignature(secret: string, headers: SignatureHeaders, body: Buffer, opts: { toleranceSeconds: number; now?: number }): SignatureResult {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || id.length > 200 || !/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: "missing_headers" };
  const ts = Number(timestamp);
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (Math.abs(now - ts) > opts.toleranceSeconds) return { ok: false, reason: "stale" };
  const expected = Buffer.from(signPayload(secret, id, ts, body));
  for (const part of signature.split(" ")) {
    const [version, sig] = part.split(",", 2);
    if (version !== "v1" || !sig) continue;
    const given = Buffer.from(sig);
    if (given.length === expected.length && timingSafeEqual(given, expected)) return { ok: true, id, timestamp: ts };
  }
  return { ok: false, reason: "bad_signature" };
}
