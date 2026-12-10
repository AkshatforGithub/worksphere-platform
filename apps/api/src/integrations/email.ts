/**
 * Email providers behind one interface. Sending happens only in the worker
 * (job `email.send`), never inside a request, so a slow or failing provider
 * can't slow the app down; the job retries temporary failures with backoff.
 *
 *   - `log`: writes a line to the worker log; nothing leaves the machine.
 *   - `smtp`: any SMTP server (Mailpit locally, or a provider's SMTP relay).
 *   - `resend`: Resend's HTTP API. The delivery id is sent as the Idempotency-Key,
 *     so a retry after a lost response is not delivered twice.
 */
import nodemailer, { type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import type { Config } from "../config.js";
import type { Logger } from "../lib/logger.js";

export type OutgoingEmail = { id: string; to: string; subject: string; text: string; html: string };
export type SendResult = { messageId: string };

export interface EmailSender {
  readonly name: "log" | "smtp" | "resend";
  send(email: OutgoingEmail, signal: AbortSignal): Promise<SendResult>;
}

/** `permanent`: retrying can't help (bad address, rejected by the provider). `detail` is for logs only. */
export class EmailError extends Error {
  constructor(
    readonly permanent: boolean,
    readonly detail: string,
  ) {
    super(`email ${permanent ? "rejected" : "failed"}: ${detail}`);
  }
}

export function emailSenderFromConfig(config: Config, logger: Logger): EmailSender | null {
  switch (config.EMAIL_DRIVER) {
    case "off":
      return null;
    case "log":
      return new LogSender(logger);
    case "smtp":
      return new SmtpSender(config.SMTP_URL, config.EMAIL_FROM, config.EMAIL_TIMEOUT_MS);
    case "resend":
      return new ResendSender(config.RESEND_BASE_URL, config.RESEND_API_KEY, config.EMAIL_FROM);
  }
}

/** "jane.doe@acme.test" -> "j***@acme.test", for logs. */
export const maskEmail = (address: string) => address.replace(/^(.)[^@]*(@.*)$/, "$1***$2");

export class LogSender implements EmailSender {
  readonly name = "log";
  constructor(private readonly logger: Logger) {}
  async send(email: OutgoingEmail): Promise<SendResult> {
    this.logger.info({ emailId: email.id, to: maskEmail(email.to), subject: email.subject }, "email (log driver, not sent)");
    return { messageId: `log-${email.id}` };
  }
}

export class SmtpSender implements EmailSender {
  readonly name = "smtp";
  private readonly transport: Transporter;
  constructor(
    url: string,
    private readonly from: string,
    timeoutMs: number,
  ) {
    this.transport = nodemailer.createTransport({ url, connectionTimeout: timeoutMs, greetingTimeout: timeoutMs, socketTimeout: timeoutMs } as SMTPTransport.Options);
  }

  async send(email: OutgoingEmail, signal: AbortSignal): Promise<SendResult> {
    if (signal.aborted) throw new EmailError(false, "aborted");
    try {
      // A stable Message-ID lets mail clients drop a duplicate if a retry ever resends.
      const info = await this.transport.sendMail({ from: this.from, to: email.to, subject: email.subject, text: email.text, html: email.html, messageId: `<${email.id}@worksphere.mail>` });
      return { messageId: info.messageId };
    } catch (err) {
      const code = (err as { responseCode?: number }).responseCode;
      // SMTP 5xx replies are permanent; 4xx and connection problems are worth retrying.
      throw new EmailError(typeof code === "number" && code >= 500, code ? `SMTP ${code}` : (err as Error).message);
    }
  }
}

export class ResendSender implements EmailSender {
  readonly name = "resend";
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(email: OutgoingEmail, signal: AbortSignal): Promise<SendResult> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl.replace(/\/+$/, "")}/emails`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json", "idempotency-key": email.id },
        body: JSON.stringify({ from: this.from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
        signal,
      });
    } catch (err) {
      throw new EmailError(false, signal.aborted ? "timeout" : (err as Error).message);
    }
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
    if (res.ok && typeof body?.id === "string") return { messageId: body.id };
    if (res.ok) throw new EmailError(false, "response without an id");
    // 409: the same idempotency key is still being processed; 429 and 5xx: temporary.
    const temporary = res.status === 409 || res.status === 429 || res.status >= 500;
    throw new EmailError(!temporary, `HTTP ${res.status}`);
  }
}
