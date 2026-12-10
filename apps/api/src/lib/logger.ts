import { pino, type Logger } from "pino";

/** Structured JSON logs. Authorization headers and cookies are never logged. */
export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: { paths: ["req.headers.authorization", "req.headers.cookie", "*.apiKey", "*.token"], remove: true },
    base: { service: "worksphere-api" },
  });
}
export type { Logger };
