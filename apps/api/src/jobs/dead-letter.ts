/**
 * Dead letters: jobs that failed every attempt (or can never succeed) are copied
 * to Postgres, where owners can see them and retry them deliberately. Retrying
 * is safe because every processor is idempotent.
 */
import { sql } from "drizzle-orm";
import type { Job } from "bullmq";
import type { Db } from "../db/client.js";
import { newId } from "../lib/ids.js";
import { jobId as makeJobId, payloads, QUEUE_OF, type JobName, type Queues } from "./queues.js";

export function isFinalFailure(job: Pick<Job, "attemptsMade" | "opts">, err: Error): boolean {
  return err.name === "UnrecoverableError" || job.attemptsMade >= (job.opts.attempts ?? 1);
}

/** Which organization a job belongs to, so owners only ever see their own dead letters. */
async function orgOf(db: Db, data: Record<string, unknown>): Promise<string | null> {
  if (typeof data.orgId === "string") return data.orgId;
  if (typeof data.eventId === "string") {
    const { rows } = await db.execute<{ org_id: string }>(sql`select org_id from activity_events where id = ${data.eventId}`);
    return rows[0]?.org_id ?? null;
  }
  if (typeof data.deliveryId === "string") {
    const { rows } = await db.execute<{ org_id: string }>(sql`select org_id from email_deliveries where id = ${data.deliveryId}`);
    return rows[0]?.org_id ?? null;
  }
  if (typeof data.runId === "string") {
    const { rows } = await db.execute<{ org_id: string }>(sql`select org_id from agent_runs where id = ${data.runId}`);
    return rows[0]?.org_id ?? null;
  }
  return null;
}

export async function recordDeadLetter(db: Db, queue: string, job: Pick<Job, "id" | "name" | "data" | "attemptsMade">, err: Error) {
  const data = (job.data ?? {}) as Record<string, unknown>;
  await db.execute(sql`
    insert into dead_letter_jobs (id, queue, job_name, job_id, org_id, payload, error, attempts)
    values (${newId("dlq")}, ${queue}, ${job.name}, ${String(job.id)}, ${await orgOf(db, data)}, ${JSON.stringify(data)}::jsonb,
            ${err.message.slice(0, 1000)}, ${job.attemptsMade})
    on conflict (queue, job_id) do update set error = excluded.error, attempts = excluded.attempts, failed_at = now(),
      status = 'dead', resolved_at = null, resolved_by = null`);
}

export type DeadLetter = { id: string; queue: string; job_name: string; job_id: string; payload: Record<string, unknown>; status: string };

/** Puts a dead job back on its queue under a new id. Returns the new job id. */
export async function retryDeadLetter(db: Db, queues: Queues, dead: DeadLetter, userId: string): Promise<string> {
  const name = dead.job_name as JobName;
  if (!(name in payloads)) throw new Error(`unknown job ${dead.job_name}`);
  const data = payloads[name].parse(dead.payload);
  const newId_ = makeJobId(dead.job_id, "retry", String(Date.now()));
  await queues[QUEUE_OF[name]].add(name, data, { jobId: newId_ });
  await db.execute(sql`update dead_letter_jobs set status = 'retried', resolved_at = now(), resolved_by = ${userId} where id = ${dead.id}`);
  return newId_;
}
