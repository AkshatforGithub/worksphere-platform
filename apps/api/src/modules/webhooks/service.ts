/**
 * Delivery reports from the email provider. Each event is applied at most
 * once: its id is inserted into `webhook_events` in the same transaction as
 * its effect, so a redelivery (providers retry until they get a 2xx) is
 * recognised and acknowledged without changing anything again.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import type { Logger } from "../../lib/logger.js";

/** Only the fields we use; everything else in the payload is ignored. */
export const emailEvent = z.object({
  type: z.string().min(1).max(100),
  data: z
    .object({
      email_id: z.string().min(1).max(200).optional(),
      bounce: z.object({ type: z.string().max(50).optional() }).passthrough().optional(),
    })
    .passthrough(),
});
export type EmailEvent = z.infer<typeof emailEvent>;

/** Which delivery status an event moves an email to, and whether the address should get no more mail. */
function effectOf(e: EmailEvent): { status: "delivered" | "bounced" | "complained"; from: string[]; suppress: "bounced" | "complained" | null } | null {
  switch (e.type) {
    case "email.delivered":
      return { status: "delivered", from: ["sent"], suppress: null };
    case "email.bounced": {
      // Soft bounces (mailbox full, greylisting) don't stop future mail; hard ones do.
      const soft = /transient|temporary|soft/i.test(e.data.bounce?.type ?? "");
      return { status: "bounced", from: ["sent", "delivered", "bounced"], suppress: soft ? null : "bounced" };
    }
    case "email.complained":
      return { status: "complained", from: ["sent", "delivered"], suppress: "complained" };
    default:
      return null;
  }
}

export type WebhookOutcome = { duplicate: boolean; outcome: "applied" | "ignored" };

export async function applyEmailEvent(db: Db, logger: Logger, provider: string, eventId: string, event: EmailEvent): Promise<WebhookOutcome> {
  return db.transaction(async (tx) => {
    const effect = effectOf(event);
    let outcome: "applied" | "ignored" = "ignored";
    // Claim the event id first: a concurrent or repeated delivery stops here.
    const claimed = await tx.execute(sql`
      insert into webhook_events (provider, event_id, type, outcome) values (${provider}, ${eventId}, ${event.type}, 'ignored')
      on conflict do nothing returning event_id`);
    if (claimed.rows.length === 0) return { duplicate: true, outcome: "ignored" as const };

    if (effect && event.data.email_id) {
      const { rows } = await tx.execute<{ id: string; to_address: string }>(sql`
        update email_deliveries set status = ${effect.status}, reported_at = now()
         where provider = ${provider} and provider_message_id = ${event.data.email_id}
           and status = any(${`{${effect.from.join(",")}}`}::text[])
        returning id, to_address`);
      const delivery = rows[0];
      if (delivery) {
        outcome = "applied";
        if (effect.suppress) {
          await tx.execute(sql`insert into email_suppressions (email, reason) values (lower(${delivery.to_address}), ${effect.suppress}) on conflict (email) do nothing`);
        }
        logger.info({ provider, eventId, type: event.type, emailId: delivery.id, suppressed: Boolean(effect.suppress) }, "email webhook applied");
      }
    }
    if (outcome === "applied") await tx.execute(sql`update webhook_events set outcome = 'applied' where provider = ${provider} and event_id = ${eventId}`);
    return { duplicate: false, outcome };
  });
}
