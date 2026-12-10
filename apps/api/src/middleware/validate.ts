import type { z } from "zod";
import { AppError } from "../lib/errors.js";

/** Parses untrusted input; on failure throws a VALIDATION error with one message per field. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const details: Record<string, string> = {};
  for (const issue of result.error.issues) details[issue.path.join(".") || "body"] ??= issue.message;
  throw new AppError("VALIDATION", "Some fields are invalid.", details);
}
