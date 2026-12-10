import { randomBytes } from "node:crypto";

/** Prefixed, URL-safe ids such as `prj_k3v9x0q2m1a7`, readable in logs and URLs. */
export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "0")}`;
}
