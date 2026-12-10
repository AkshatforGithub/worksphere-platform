import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LocalStore } from "../../integrations/storage.js";
import { cleanupAttachments } from "../../jobs/processors/maintenance.js";
import { as, db, logger, makeApp, pool, resetDb } from "../../test/helpers.js";

let dir: string;
let store: LocalStore;
let app: ReturnType<typeof makeApp>;
let clock = Date.now();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ws-attachments-"));
});
beforeEach(async () => {
  await resetDb();
  clock = Date.now();
  store = new LocalStore({ dir, baseUrl: "http://api.test", secret: "x".repeat(40), ttlSeconds: 300, now: () => clock });
  app = makeApp({ storage: store });
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await pool.end();
});

const bytes = Buffer.from("Release checklist\n- tag\n- notes\n");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const meta = (overrides: Record<string, unknown> = {}) => ({ fileName: "checklist.txt", contentType: "text/plain", sizeBytes: bytes.length, sha256: sha(bytes), ...overrides });
/** The signed URL's path and query, to call the same app the URL points at. */
const pathOf = (url: string) => url.replace("http://api.test", "");
const rows = async (q: string) => (await pool.query(q)).rows;

async function upload(user: "u_member" | "u_pm" = "u_member", body: Buffer = bytes, taskId = "t1") {
  const start = await as(app, user).post(`/api/v1/tasks/${taskId}/attachments`).send(meta({ sizeBytes: body.length, sha256: sha(body) }));
  expect(start.status).toBe(201);
  const { attachment, upload: link } = start.body.data;
  const put = await request(app).put(pathOf(link.url)).set(link.headers).send(body);
  expect(put.status).toBe(200);
  return attachment.id as string;
}

describe("attachments", () => {
  it("uploads through a signed link, checks the checksum, then lists and downloads the file (success path)", async () => {
    const start = await as(app, "u_member").post("/api/v1/tasks/t1/attachments").send(meta());
    expect(start.status).toBe(201);
    expect(start.body.data.attachment).toMatchObject({ fileName: "checklist.txt", status: "pending", uploadedByName: "Jay Member" });
    expect(start.body.data.upload).toMatchObject({ method: "PUT", headers: { "content-type": "text/plain" } });
    // Pending files are not on the task yet.
    expect((await as(app, "u_member").get("/api/v1/tasks/t1/attachments")).body.data).toEqual([]);

    const link = start.body.data.upload;
    expect((await request(app).put(pathOf(link.url)).set(link.headers).send(bytes)).status).toBe(200);
    const done = await as(app, "u_member").post(`/api/v1/attachments/${start.body.data.attachment.id}/complete`);
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe("ready");

    const list = await as(app, "u_pm").get("/api/v1/tasks/t1/attachments");
    expect(list.body.data).toEqual([expect.objectContaining({ fileName: "checklist.txt", sizeBytes: bytes.length, sha256: sha(bytes) })]);

    const dl = await as(app, "u_pm").get(`/api/v1/attachments/${start.body.data.attachment.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers["cache-control"]).toBe("no-store");
    const file = await request(app).get(pathOf(dl.body.data.url));
    expect(file.status).toBe(200);
    expect(file.text).toBe(bytes.toString());
    expect(file.headers["content-disposition"]).toBe(`attachment; filename="checklist.txt"; filename*=UTF-8''checklist.txt`);
    expect(file.headers["content-security-policy"]).toContain("sandbox");

    expect(await rows(`select type, data->>'fileName' as file from activity_events where type like 'attachment.%'`)).toEqual([{ type: "attachment.added", file: "checklist.txt" }]);
  });

  it("finishing twice is safe: one activity entry, same result", async () => {
    const id = await upload();
    const [a, b] = await Promise.all([as(app, "u_member").post(`/api/v1/attachments/${id}/complete`), as(app, "u_member").post(`/api/v1/attachments/${id}/complete`)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await rows(`select count(*)::int as n from activity_events where type = 'attachment.added'`)).toEqual([{ n: 1 }]);
  });

  it("validates file metadata (invalid input)", async () => {
    const post = (body: Record<string, unknown>) => as(app, "u_member").post("/api/v1/tasks/t1/attachments").send(body);
    const html = await post(meta({ contentType: "text/html" }));
    expect(html.status).toBe(400);
    expect(html.body.error.details.contentType).toMatch(/can't be attached/);
    expect((await post(meta({ contentType: "image/svg+xml" }))).status).toBe(400);
    expect((await post(meta({ sizeBytes: 26_214_401 }))).status).toBe(400);
    expect((await post(meta({ sizeBytes: 0 }))).status).toBe(400);
    expect((await post(meta({ sha256: "abc" }))).status).toBe(400);
    expect((await post(meta({ fileName: "../.." }))).status).toBe(400);
    expect((await post(meta({ extra: true }))).status).toBe(400);
    // Path parts are stripped from the name, never used for storage.
    const named = await post(meta({ fileName: "C:\\temp\\..\\report.txt" }));
    expect(named.body.data.attachment.fileName).toBe("report.txt");
  });

  it("rejects an upload whose bytes don't match the announced checksum, and removes them", async () => {
    const start = await as(app, "u_member").post("/api/v1/tasks/t1/attachments").send(meta());
    const link = start.body.data.upload;
    const tampered = Buffer.from("Release checklist\n- tag\n- NOTES\n");
    expect(tampered.length).toBe(bytes.length);
    await request(app).put(pathOf(link.url)).set(link.headers).send(tampered);
    const done = await as(app, "u_member").post(`/api/v1/attachments/${start.body.data.attachment.id}/complete`);
    expect(done.status).toBe(409);
    expect(done.body.error.message).toMatch(/checksum/);
    expect(await rows(`select status from attachments`)).toEqual([{ status: "rejected" }]);
    expect(await store.read(`org/org_acme/att/${start.body.data.attachment.id}`)).toBeNull();
    expect((await as(app, "u_member").post(`/api/v1/attachments/${start.body.data.attachment.id}/complete`)).status).toBe(409);
  });

  it("says when the file hasn't been uploaded yet (failure path)", async () => {
    const start = await as(app, "u_member").post("/api/v1/tasks/t1/attachments").send(meta());
    const done = await as(app, "u_member").post(`/api/v1/attachments/${start.body.data.attachment.id}/complete`);
    expect(done.status).toBe(412);
  });

  it("keeps files inside the organization and enforces who may finish and remove them (authorization)", async () => {
    const id = await upload("u_member");
    // Only the uploader finishes an upload.
    expect((await as(app, "u_pm").post(`/api/v1/attachments/${id}/complete`)).status).toBe(403);
    await as(app, "u_member").post(`/api/v1/attachments/${id}/complete`);

    for (const call of [
      as(app, "u_gowner").get("/api/v1/tasks/t1/attachments"),
      as(app, "u_gowner").post("/api/v1/tasks/t1/attachments").send(meta()),
      as(app, "u_gowner").get(`/api/v1/attachments/${id}/download`),
      as(app, "u_gowner").delete(`/api/v1/attachments/${id}`),
      as(app, "u_member").get("/api/v1/tasks/t10/attachments"),
    ]) {
      expect((await call).status).toBe(404);
    }
    expect((await request(app).get("/api/v1/tasks/t1/attachments")).status).toBe(401);

    // Another member can't remove it; a project manager can, and that is audited.
    expect((await as(app, "u_ravi").delete(`/api/v1/attachments/${id}`)).status).toBe(403);
    expect((await as(app, "u_pm").delete(`/api/v1/attachments/${id}`)).status).toBe(204);
    expect((await as(app, "u_member").get("/api/v1/tasks/t1/attachments")).body.data).toEqual([]);
    expect(await rows(`select action, actor_id from audit_events where action = 'attachment.moderated'`)).toEqual([{ action: "attachment.moderated", actor_id: "u_pm" }]);
  });

  it("signed links can't be altered, reused for another operation, or used after they expire", async () => {
    const start = await as(app, "u_member").post("/api/v1/tasks/t1/attachments").send(meta());
    const link = start.body.data.upload;
    const url = new URL(link.url);
    const put = (path: string, body: Buffer = bytes, type = "text/plain") => request(app).put(path).set("content-type", type).send(body);

    url.searchParams.set("size", String(bytes.length + 1));
    expect((await put(url.pathname + url.search)).status).toBe(403);
    const otherKey = pathOf(link.url).replace(/att\/att_[a-z0-9]+/, "att/att_someoneelse");
    expect((await put(otherKey)).status).toBe(403);
    expect((await put(pathOf(link.url), bytes, "application/pdf")).status).toBe(400);
    expect((await put(pathOf(link.url), Buffer.concat([bytes, Buffer.from("x")]))).status).toBe(400);
    // An upload link is not a download link.
    expect((await request(app).get(pathOf(link.url))).status).toBe(403);

    clock += 301_000;
    const late = await put(pathOf(link.url));
    expect(late.status).toBe(403);
    expect(late.body.error.message).toMatch(/expired/);
  });

  it("answers 503 when storage is switched off, and the rest of the API still works", async () => {
    const off = makeApp({ storage: null });
    expect((await as(off, "u_member").post("/api/v1/tasks/t1/attachments").send(meta())).status).toBe(503);
    expect((await as(off, "u_member").get("/api/v1/tasks/t1")).status).toBe(200);
  });

  it("the cleanup job purges deleted files and abandoned uploads, once", async () => {
    const kept = await upload();
    await as(app, "u_member").post(`/api/v1/attachments/${kept}/complete`);
    const deleted = await upload();
    await as(app, "u_member").post(`/api/v1/attachments/${deleted}/complete`);
    await as(app, "u_member").delete(`/api/v1/attachments/${deleted}`);
    const abandoned = await upload();
    await pool.query(`update attachments set deleted_at = now() - interval '2 days' where id = $1`, [deleted]);
    await pool.query(`update attachments set created_at = now() - interval '2 days' where id = $1`, [abandoned]);

    expect(await cleanupAttachments({ db, store, logger })).toEqual({ purged: 2 });
    expect(await cleanupAttachments({ db, store, logger })).toEqual({ purged: 0 });
    expect(await store.read(`org/org_acme/att/${kept}`)).not.toBeNull();
    expect(await store.read(`org/org_acme/att/${deleted}`)).toBeNull();
    expect(await store.read(`org/org_acme/att/${abandoned}`)).toBeNull();
  });
});
