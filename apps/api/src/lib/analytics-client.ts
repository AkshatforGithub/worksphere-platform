/**
 * Client for the analytics service (services/analytics, FastAPI).
 *
 * Each call carries a fresh token, valid for 60 seconds, signed with a secret
 * only this API and the analytics service know. It names the user the call is
 * made for and their organization role; the service scopes every query by it.
 * The browser never talks to the analytics service directly.
 *
 * Failures never leak upstream details: the caller sees a short message and,
 * where it helps, a Retry-After hint. Core features do not depend on this.
 */
import { randomBytes } from "node:crypto";
import { SignJWT } from "jose";
import type { Config } from "../config.js";
import type { OrgUser } from "../types.js";
import { AppError } from "./errors.js";
import type { Logger } from "./logger.js";

export const SERVICE_AUDIENCE = "worksphere-analytics";
export const SERVICE_TOKEN_TTL_SECONDS = 60;

export type AnalyticsRequest = {
  method: "GET" | "POST";
  path: string;
  user: Pick<OrgUser, "id" | "orgId" | "role">;
  requestId: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
  timeoutMs?: number;
};

export interface AnalyticsClient {
  readonly enabled: boolean;
  call<T = unknown>(req: AnalyticsRequest): Promise<T>;
}

type Fetch = typeof fetch;

const passThrough = new Set(["VALIDATION", "NOT_FOUND", "FORBIDDEN", "RATE_LIMITED"]);

export function signServiceToken(user: AnalyticsRequest["user"], secret: string, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  return new SignJWT({ orgId: user.orgId, role: user.role })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(user.id)
    .setIssuer("worksphere-api")
    .setAudience(SERVICE_AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + SERVICE_TOKEN_TTL_SECONDS)
    .setJti(randomBytes(12).toString("base64url"))
    .sign(new TextEncoder().encode(secret));
}

export function createAnalyticsClient(config: Config, logger: Logger, fetchImpl: Fetch = fetch): AnalyticsClient {
  const base = config.ANALYTICS_URL.replace(/\/+$/, "");
  const enabled = base !== "";
  const unavailable = (retryAfterSeconds = 10) =>
    new AppError("UNAVAILABLE", "Analytics is temporarily unavailable. The rest of WorkSphere is not affected.", undefined, { retryAfterSeconds });

  return {
    enabled,
    async call<T>(req: AnalyticsRequest): Promise<T> {
      if (!enabled) throw new AppError("UNAVAILABLE", "Analytics is not switched on for this deployment.");
      const url = new URL(base + req.path);
      for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
      const token = await signServiceToken(req.user, config.ANALYTICS_SERVICE_SECRET);
      const started = Date.now();
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: req.method,
          headers: { authorization: `Bearer ${token}`, "x-request-id": req.requestId, "content-type": "application/json", accept: "application/json" },
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
          signal: AbortSignal.timeout(req.timeoutMs ?? config.ANALYTICS_TIMEOUT_MS),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        logger.warn({ requestId: req.requestId, path: req.path, ms: Date.now() - started, kind: timedOut ? "timeout" : "unreachable" }, "analytics call failed");
        throw unavailable();
      }
      const payload = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string; message?: string; details?: Record<string, string> } } | null;
      if (res.ok && payload && "data" in payload) return payload.data as T;

      const code = payload?.error?.code ?? "";
      const retryAfter = Number(res.headers.get("retry-after")) || undefined;
      if (passThrough.has(code) && payload?.error?.message) {
        throw new AppError(code as "VALIDATION", payload.error.message, payload.error.details, retryAfter ? { retryAfterSeconds: retryAfter } : undefined);
      }
      // 401 here means the two services disagree about the secret: an operator problem, not the user's.
      logger.error({ requestId: req.requestId, path: req.path, status: res.status, code }, "analytics call rejected");
      throw unavailable(retryAfter ?? 10);
    },
  };
}
