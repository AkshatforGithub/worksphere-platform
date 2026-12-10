/**
 * Provider drivers. The S3 and SMTP tests talk to the local RustFS and Mailpit
 * containers (docker-compose.dev.yml) and are skipped when those aren't running;
 * everything else is offline.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmailError, maskEmail, ResendSender, SmtpSender } from "./email.js";
import { invitationEmail, notificationEmail } from "./email-templates.js";
import { buildCalendar, escapeText, fold } from "./ics.js";
import { contentDisposition, S3Store, StorageError } from "./storage.js";
import { signPayload, verifySignature } from "../modules/webhooks/signature.js";

afterEach(() => vi.restoreAllMocks());

const S3 = { endpoint: process.env.S3_TEST_ENDPOINT ?? "http://127.0.0.1:9100", accessKeyId: "worksphere", secretAccessKey: "worksphere-dev-secret" };
const MAILPIT = { smtp: process.env.SMTP_TEST_URL ?? "smtp://127.0.0.1:1026", api: process.env.MAILPIT_TEST_API ?? "http://127.0.0.1:8026" };
const reachable = async (url: string) => fetch(url, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
const s3Up = await reachable(S3.endpoint);
const mailpitUp = await reachable(`${MAILPIT.api}/api/v1/info`);

describe.skipIf(!s3Up)("S3 driver against a real S3-compatible store", () => {
  const store = new S3Store({ ...S3, region: "us-east-1", bucket: "worksphere-test", forcePathStyle: true, ttlSeconds: 60, timeoutMs: 5000 });
  const bytes = Buffer.from("%PDF-1.4 fake pdf for tests\n");

  it("uploads with a presigned PUT, reads back, downloads with a presigned GET and removes", async () => {
    await store.ensureBucket();
    const key = `org/org_acme/att/att_s3test${Date.now()}`;
    const up = await store.presignUpload(key, { contentType: "application/pdf", sizeBytes: bytes.length });
    expect(up.url).toContain("X-Amz-Signature=");
    expect((await fetch(up.url, { method: "PUT", headers: up.headers, body: bytes })).status).toBe(200);

    const read = await store.read(key);
    expect(read && createHash("sha256").update(read).digest("hex")).toBe(createHash("sha256").update(bytes).digest("hex"));

    const down = await store.presignDownload(key, { fileName: "Q1 report.pdf", contentType: "application/pdf" });
    const res = await fetch(down.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(contentDisposition("Q1 report.pdf"));
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes);

    await store.remove(key);
    expect(await store.read(key)).toBeNull();
    await store.remove(key); // removing again is fine (retry-safe)
  });

  it("the store refuses a presigned upload with another content type or an altered signature", async () => {
    await store.ensureBucket();
    const key = `org/org_acme/att/att_s3deny${Date.now()}`;
    const up = await store.presignUpload(key, { contentType: "application/pdf", sizeBytes: bytes.length });
    expect((await fetch(up.url, { method: "PUT", headers: { "content-type": "text/html" }, body: bytes })).status).toBe(403);
    const altered = up.url.replace(/X-Amz-Signature=([0-9a-f])/, (_m, c: string) => `X-Amz-Signature=${c === "0" ? "1" : "0"}`);
    expect((await fetch(altered, { method: "PUT", headers: up.headers, body: bytes })).status).toBe(403);
    expect(await store.read(key)).toBeNull();
  });

  it("reports a storage outage as a retryable error", async () => {
    const down = new S3Store({ ...S3, endpoint: "http://127.0.0.1:9", region: "us-east-1", bucket: "x", forcePathStyle: true, ttlSeconds: 60, timeoutMs: 500 });
    await expect(down.read("org/a/att/b")).rejects.toMatchObject({ retryable: true });
  });
});

describe("storage keys", () => {
  it("only accepts keys the API generates", async () => {
    const store = new S3Store({ ...S3, region: "auto", bucket: "b", forcePathStyle: true, ttlSeconds: 60, timeoutMs: 500 });
    for (const bad of ["../etc/passwd", "org/../x", "/abs", "Org/A", "a//b", "a b"]) await expect(store.presignUpload(bad, { contentType: "text/plain", sizeBytes: 1 })).rejects.toBeInstanceOf(StorageError);
    expect(store.objectUrl("org/org_acme/att/att_1")).toBe(`${S3.endpoint}/b/org/org_acme/att/att_1`);
  });

  it("builds a safe Content-Disposition for any file name", () => {
    expect(contentDisposition('na"me\\.pdf')).toBe(`attachment; filename="na_me_.pdf"; filename*=UTF-8''na%22me%5C.pdf`);
    expect(contentDisposition("résumé.pdf")).toContain("filename*=UTF-8''r%C3%A9sum%C3%A9.pdf");
  });
});

describe.skipIf(!mailpitUp)("SMTP driver against Mailpit", () => {
  it("delivers the message with a stable Message-ID", async () => {
    const sender = new SmtpSender(MAILPIT.smtp, "WorkSphere <no-reply@worksphere.test>", 5000);
    const id = `eml_smtptest${Date.now()}`;
    await sender.send({ id, to: "member@acme.test", subject: `Test ${id}`, text: "hello", html: "<p>hello</p>" }, AbortSignal.timeout(5000));
    const search = (await (await fetch(`${MAILPIT.api}/api/v1/search?query=${encodeURIComponent(`subject:"Test ${id}"`)}`)).json()) as { messages: Record<string, unknown>[] };
    expect(search.messages[0]).toMatchObject({ Subject: `Test ${id}`, MessageID: `${id}@worksphere.mail` });
  });

  it("treats an unreachable server as a temporary failure", async () => {
    const sender = new SmtpSender("smtp://127.0.0.1:9", "a@b.test", 500);
    await expect(sender.send({ id: "eml_x", to: "a@b.test", subject: "s", text: "t", html: "h" }, AbortSignal.timeout(2000))).rejects.toMatchObject({ permanent: false });
  });
});

describe("Resend driver", () => {
  const email = { id: "eml_abc123", to: "member@acme.test", subject: "Hi", text: "t", html: "<p>t</p>" };
  const respond = (status: number, body: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

  it("sends the delivery id as the idempotency key and returns the provider's id", async () => {
    const spy = respond(200, { id: "re_123" });
    const result = await new ResendSender("https://api.resend.test", "re_key", "WorkSphere <a@b.test>").send(email, AbortSignal.timeout(1000));
    expect(result).toEqual({ messageId: "re_123" });
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe("https://api.resend.test/emails");
    expect((init!.headers as Record<string, string>)["idempotency-key"]).toBe("eml_abc123");
    expect(JSON.parse(init!.body as string)).toMatchObject({ to: ["member@acme.test"], subject: "Hi" });
  });

  it("classifies failures: 4xx rejected for good, 409/429/5xx and network errors retried", async () => {
    const sender = new ResendSender("https://api.resend.test", "k", "a@b.test");
    const outcome = async () => sender.send(email, AbortSignal.timeout(1000)).catch((e: EmailError) => e.permanent);
    respond(422, { message: "invalid to" });
    expect(await outcome()).toBe(true);
    for (const status of [409, 429, 503]) {
      respond(status, {});
      expect(await outcome()).toBe(false);
    }
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    expect(await outcome()).toBe(false);
  });
});

describe("email content", () => {
  it("escapes data in the HTML part and keeps a plain-text part", () => {
    const mail = notificationEmail({ title: "Jay assigned you WS-1", body: 'WS-1: <script>alert("x")</script>', orgName: "Acme", url: "http://web.test/projects/p", settingsUrl: "http://web.test/integrations" });
    expect(mail.subject).toBe("[Acme] Jay assigned you WS-1");
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.text).toContain('WS-1: <script>alert("x")</script>');
    expect(invitationEmail({ orgName: "Acme", inviterName: "Omar", role: "member", url: "u", expiresOn: "2026-12-17" }).text).toContain("as a member");
  });

  it("masks addresses for logs", () => expect(maskEmail("jane.doe@acme.test")).toBe("j***@acme.test"));
});

describe("iCalendar output", () => {
  it("escapes text and folds long lines at 75 octets without splitting characters", () => {
    expect(escapeText("a;b,c\\d\ne")).toBe("a\\;b\\,c\\\\d\\ne");
    const folded = fold(`SUMMARY:${"é".repeat(60)}`);
    for (const line of folded.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(`SUMMARY:${"é".repeat(60)}`);
  });

  it("writes all-day events with CRLF line endings", () => {
    const ics = buildCalendar({ name: "WorkSphere · Acme", events: [{ uid: "task-t1@worksphere", date: "2026-12-31", summary: "WS-1 · Ship, then rest" }], now: new Date("2026-12-10T10:00:00Z") });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n");
    expect(ics).toContain("SUMMARY:WS-1 · Ship\\, then rest");
    expect(ics).toContain("DTSTAMP:20261210T100000Z");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});

describe("webhook signatures", () => {
  const secret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
  const body = Buffer.from(JSON.stringify({ type: "email.delivered", data: { email_id: "re_1" } }));
  const now = 1_765_000_000_000;
  const ts = String(now / 1000);
  const sig = `v1,${signPayload(secret, "msg_1", Number(ts), body)}`;
  const check = (headers: Record<string, string | undefined>, b = body, at = now) => verifySignature(secret, headers, b, { toleranceSeconds: 300, now: at });

  it("accepts a valid signature, also among several during secret rotation", () => {
    expect(check({ id: "msg_1", timestamp: ts, signature: sig })).toEqual({ ok: true, id: "msg_1", timestamp: Number(ts) });
    expect(check({ id: "msg_1", timestamp: ts, signature: `v1,AAAA ${sig}` }).ok).toBe(true);
  });

  it("refuses altered bodies, other ids, wrong secrets, missing headers and old timestamps", () => {
    expect(check({ id: "msg_1", timestamp: ts, signature: sig }, Buffer.from(body.toString().replace("re_1", "re_2")))).toEqual({ ok: false, reason: "bad_signature" });
    expect(check({ id: "msg_2", timestamp: ts, signature: sig })).toEqual({ ok: false, reason: "bad_signature" });
    const other = `whsec_${Buffer.from("another-secret-another-secret!!").toString("base64")}`;
    expect(check({ id: "msg_1", timestamp: ts, signature: `v1,${signPayload(other, "msg_1", Number(ts), body)}` })).toEqual({ ok: false, reason: "bad_signature" });
    expect(check({ id: "msg_1", timestamp: ts, signature: `v2,${sig.slice(3)}` })).toEqual({ ok: false, reason: "bad_signature" });
    expect(check({ id: "msg_1", timestamp: ts })).toEqual({ ok: false, reason: "missing_headers" });
    expect(check({ id: "msg_1", timestamp: ts, signature: sig }, body, now + 301_000)).toEqual({ ok: false, reason: "stale" });
  });
});
