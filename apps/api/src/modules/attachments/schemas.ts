import { z } from "zod";

/**
 * File types people may attach. No HTML or SVG (they can carry scripts), and
 * downloads are always served as attachments, never rendered inline.
 */
export const ALLOWED_CONTENT_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json",
  "application/zip",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
] as const;

/** Keeps the last path segment and drops control characters; what's left must still be a name. */
export function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
}

export const startUploadBody = (maxBytes: number) =>
  z
    .object({
      fileName: z
        .string()
        .transform(cleanFileName)
        .pipe(z.string().min(1, "Give the file a name").refine((n) => n !== "." && n !== "..", "Give the file a name")),
      contentType: z
        .string()
        .trim()
        .toLowerCase()
        .refine((t): t is (typeof ALLOWED_CONTENT_TYPES)[number] => (ALLOWED_CONTENT_TYPES as readonly string[]).includes(t), "This file type can't be attached"),
      sizeBytes: z.number().int().positive("The file is empty").max(maxBytes, `Files can be at most ${Math.floor(maxBytes / 1048576)} MB`),
      sha256: z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex characters"),
    })
    .strict();
export type StartUploadBody = z.infer<ReturnType<typeof startUploadBody>>;
