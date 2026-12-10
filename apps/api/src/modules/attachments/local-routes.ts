/**
 * The endpoints behind signed links when STORAGE_DRIVER=local. They stand in
 * for a bucket: no session, the signature in the URL is the permission, and it
 * covers the method, key, expiry, content type and (for uploads) exact size.
 */
import express, { Router } from "express";
import { AppError } from "../../lib/errors.js";
import { contentDisposition, type LocalStore } from "../../integrations/storage.js";

export function localStorageRoutes(store: LocalStore, maxBytes: number): Router {
  const keyOf = (req: express.Request) => {
    const key = (req.params as { key?: string | string[] }).key;
    return Array.isArray(key) ? key.join("/") : (key ?? "");
  };
  const check = (req: express.Request, op: "put" | "get") => {
    const v = store.verify(keyOf(req), req.query as Record<string, unknown>);
    if (!v.ok) throw new AppError("FORBIDDEN", v.reason === "expired" ? "This link has expired." : "This link is not valid.");
    if (v.grant.op !== op) throw new AppError("FORBIDDEN", "This link is not valid.");
    return v.grant;
  };

  return Router()
    .put("/*key", express.raw({ type: () => true, limit: maxBytes }), async (req, res) => {
      const grant = check(req, "put");
      if (grant.op !== "put") throw new AppError("FORBIDDEN", "This link is not valid.");
      const type = (req.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (type !== grant.contentType) throw new AppError("VALIDATION", "Content-Type doesn't match the signed upload.");
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (body.length !== grant.size) throw new AppError("VALIDATION", "The file size doesn't match the signed upload.");
      await store.write(grant.key, body);
      res.status(200).end();
    })
    .get("/*key", async (req, res) => {
      const grant = check(req, "get");
      if (grant.op !== "get") throw new AppError("FORBIDDEN", "This link is not valid.");
      const bytes = await store.read(grant.key);
      if (!bytes) throw new AppError("NOT_FOUND", "File not found.");
      res.set({
        "content-type": grant.contentType,
        "content-disposition": contentDisposition(grant.fileName),
        "cache-control": "private, no-store",
        "content-security-policy": "default-src 'none'; sandbox",
      });
      res.send(bytes);
    });
}
