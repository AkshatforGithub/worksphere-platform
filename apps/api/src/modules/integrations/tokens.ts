/** Secrets shown to a person once and stored only as SHA-256 hashes (calendar links, access tokens). */
import { createHash, randomBytes } from "node:crypto";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** 32 random bytes, URL-safe, with a readable prefix so a leaked token is easy to recognise in scans. */
export const newSecret = (prefix: "wscal" | "wsp") => `${prefix}_${randomBytes(32).toString("base64url")}`;
