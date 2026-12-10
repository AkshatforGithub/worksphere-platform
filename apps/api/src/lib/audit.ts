import type { Tx } from "../db/client.js";
import { auditEvents } from "../db/schema.js";
import { newId } from "./ids.js";

export type AuditEntry = {
  orgId: string | null;
  actorId: string | null;
  requestId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
};

/** Appends to the audit log, in the same transaction as the change it records. */
export async function recordAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditEvents).values({ id: newId("aud"), requestId: null, before: null, after: null, ...entry });
}

/** Shorthand for a change made by the signed-in user of a request. */
export const auditFor = (ctx: { user: { id: string; orgId: string }; requestId: string }) => (tx: Tx, entry: Omit<AuditEntry, "orgId" | "actorId" | "requestId">) =>
  recordAudit(tx, { ...entry, orgId: ctx.user.orgId, actorId: ctx.user.id, requestId: ctx.requestId });
