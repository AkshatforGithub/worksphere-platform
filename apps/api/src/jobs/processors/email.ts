/**
 * Email delivery. A delivery row is written first (unique dedupe key), then a
 * job sends it. Each step is safe to repeat:
 *
 *   - queueing the same email twice finds the existing row (same dedupe key);
 *   - the job sends only rows still `queued`, and passes the row id to the
 *     provider as its idempotency key, so a retry after a lost response is
 *     recognised by the provider instead of delivered again;
 *   - opt-outs and suppressed addresses (bounces, complaints) are checked at
 *     send time, so a later change is respected even for queued mail.
 */
import { UnrecoverableError } from "bullmq";
import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { EmailError, maskEmail, type EmailSender } from "../../integrations/email.js";
import { invitationEmail, notificationEmail, type RenderedEmail } from "../../integrations/email-templates.js";
import { newId } from "../../lib/ids.js";
import type { Logger } from "../../lib/logger.js";
import { jobId, type Queues } from "../queues.js";

export type EmailDraft = RenderedEmail & { orgId: string; userId: string | null; kind: string; to: string; dedupeKey: string };
export type MailLinks = { webUrl: string };

/** Records the email (once per dedupe key) and queues it for sending. Returns the delivery id. */
export async function queueEmail(db: Db, queues: Pick<Queues, "emails"> | undefined, d: EmailDraft): Promise<string> {
  const { rows } = await db.execute<{ id: string; status: string }>(sql`
    insert into email_deliveries (id, org_id, user_id, kind, to_address, subject, text_body, html_body, dedupe_key)
    values (${newId("eml")}, ${d.orgId}, ${d.userId}, ${d.kind}, ${d.to}, ${d.subject}, ${d.text}, ${d.html}, ${d.dedupeKey})
    on conflict (dedupe_key) do update set dedupe_key = excluded.dedupe_key
    returning id, status`);
  const { id, status } = rows[0];
  // The job id is the delivery id: queueing again while a job is pending is a no-op in BullMQ.
  if (status === "queued" && queues) await queues.emails.add("email.send", { deliveryId: id }, { jobId: jobId("email", id) });
  return id;
}

type Recipient = { id: string; email: string; email_notifications: boolean; org_name: string };

/** Members of the organization who want email, keyed by user id. */
export async function emailRecipients(db: Db, orgId: string, userIds: string[]): Promise<Map<string, Recipient>> {
  if (userIds.length === 0) return new Map();
  const { rows } = await db.execute<Recipient>(sql`
    select u.id, u.email, u.email_notifications, o.name as org_name
      from users u
      join memberships m on m.user_id = u.id and m.org_id = ${orgId}
      join organizations o on o.id = m.org_id
     where u.id = any(${`{${userIds.join(",")}}`}::text[]) and u.email_notifications`);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Email for in-app notifications worth a message: assignments and due dates. */
export const EMAILED_TYPES = new Set(["task.assigned", "task.due_soon", "task.overdue"]);

export async function queueNotificationEmails(
  deps: { db: Db; queues?: Pick<Queues, "emails">; mail?: MailLinks },
  orgId: string,
  items: { userId: string; type: string; title: string; body: string; projectId: string | null; taskId?: string | null; dedupeKey: string }[],
) {
  if (!deps.mail) return 0;
  const wanted = items.filter((n) => EMAILED_TYPES.has(n.type));
  const people = await emailRecipients(deps.db, orgId, [...new Set(wanted.map((n) => n.userId))]);
  let queued = 0;
  for (const n of wanted) {
    const person = people.get(n.userId);
    if (!person) continue;
    const url = n.projectId ? `${deps.mail.webUrl}/projects/${n.projectId}${n.taskId ? `/tasks/${n.taskId}` : ""}` : `${deps.mail.webUrl}/my-tasks`;
    await queueEmail(deps.db, deps.queues, {
      orgId,
      userId: n.userId,
      kind: n.type,
      to: person.email,
      dedupeKey: `email:${n.dedupeKey}`,
      ...notificationEmail({ title: n.title, body: n.body, orgName: person.org_name, url, settingsUrl: `${deps.mail.webUrl}/integrations` }),
    });
    queued++;
  }
  return queued;
}

/** The invitation email for an `invitation.created` event; nothing if the invitation is no longer pending. */
export async function queueInvitationEmail(deps: { db: Db; queues?: Pick<Queues, "emails">; mail?: MailLinks }, e: { org_id: string; actor_name: string; data: Record<string, unknown> }) {
  if (!deps.mail || typeof e.data.email !== "string") return 0;
  const { rows } = await deps.db.execute<{ id: string; email: string; role: string; expires_at: Date; org_name: string }>(sql`
    select i.id, i.email, i.role, i.expires_at, o.name as org_name
      from invitations i join organizations o on o.id = i.org_id
     where i.org_id = ${e.org_id} and lower(i.email) = lower(${e.data.email}) and i.status = 'pending' and i.expires_at > now()`);
  const inv = rows[0];
  if (!inv) return 0;
  await queueEmail(deps.db, deps.queues, {
    orgId: e.org_id,
    userId: null,
    kind: "invitation",
    to: inv.email,
    dedupeKey: `email:invitation:${inv.id}`,
    ...invitationEmail({ orgName: inv.org_name, inviterName: e.actor_name, role: inv.role, url: `${deps.mail.webUrl}/login`, expiresOn: new Date(inv.expires_at).toISOString().slice(0, 10) }),
  });
  return 1;
}

type DeliveryRow = { id: string; kind: string; user_id: string | null; to_address: string; subject: string; text_body: string; html_body: string; status: string; wants_email: boolean | null; suppressed: boolean };

export async function sendEmail(deps: { db: Db; sender: EmailSender | null; timeoutMs: number; logger: Logger }, deliveryId: string) {
  const { db } = deps;
  const { rows } = await db.execute<DeliveryRow>(sql`
    select d.id, d.kind, d.user_id, d.to_address, d.subject, d.text_body, d.html_body, d.status, u.email_notifications as wants_email,
           exists (select 1 from email_suppressions s where s.email = lower(d.to_address)) as suppressed
      from email_deliveries d left join users u on u.id = d.user_id
     where d.id = ${deliveryId}`);
  const row = rows[0];
  if (!row) return { skipped: "not found" };
  if (row.status !== "queued") return { skipped: `already ${row.status}` };

  const settle = (status: string, error: string | null) =>
    db.execute(sql`update email_deliveries set status = ${status}, last_error = ${error} where id = ${row.id} and status = 'queued'`);
  if (!deps.sender) return settle("skipped", "email is turned off").then(() => ({ skipped: "email is turned off" }));
  if (row.kind !== "invitation" && row.user_id && row.wants_email === false) return settle("skipped", "recipient turned email off").then(() => ({ skipped: "opted out" }));
  if (row.suppressed) return settle("suppressed", "address bounced or complained before").then(() => ({ skipped: "suppressed" }));

  try {
    const result = await deps.sender.send({ id: row.id, to: row.to_address, subject: row.subject, text: row.text_body, html: row.html_body }, AbortSignal.timeout(deps.timeoutMs));
    await db.execute(sql`
      update email_deliveries set status = 'sent', provider = ${deps.sender.name}, provider_message_id = ${result.messageId},
             sent_at = now(), attempts = attempts + 1, last_error = null
       where id = ${row.id} and status = 'queued'`);
    deps.logger.info({ emailId: row.id, kind: row.kind, to: maskEmail(row.to_address), provider: deps.sender.name }, "email sent");
    return { sent: row.id };
  } catch (err) {
    const permanent = err instanceof EmailError && err.permanent;
    const detail = (err instanceof EmailError ? err.detail : String(err)).slice(0, 500);
    await db.execute(sql`
      update email_deliveries set attempts = attempts + 1, last_error = ${detail}, provider = ${deps.sender.name},
             status = case when ${permanent} then 'failed' else status end
       where id = ${row.id} and status = 'queued'`);
    // A rejected email is final (dead-lettered for a look); anything else is retried with backoff.
    if (permanent) throw new UnrecoverableError(`email rejected: ${detail}`);
    throw err;
  }
}
