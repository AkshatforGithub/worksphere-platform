/**
 * Queue names, job payloads and the defaults every job gets. Payloads carry
 * ids only: workers load current data themselves, so a retried job never acts
 * on a stale copy, and no personal data sits in Redis.
 */
import { Queue, type JobsOptions } from "bullmq";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { Config } from "../config.js";

export const QUEUES = { events: "events", maintenance: "maintenance", agents: "agents", emails: "emails" } as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const payloads = {
  "event.process": z.object({ eventId: z.string().min(1) }),
  "knowledge.reindex": z.object({ orgId: z.string().min(1), projectId: z.string().min(1) }),
  "reminders.scan": z.object({}).passthrough(),
  "health.snapshot": z.object({}).passthrough(),
  "agent.advance": z.object({ runId: z.string().min(1) }),
  "email.send": z.object({ deliveryId: z.string().min(1) }),
  "attachments.cleanup": z.object({}).passthrough(),
} as const;
export type JobName = keyof typeof payloads;

export function defaultJobOptions(config: Pick<Config, "JOB_ATTEMPTS" | "JOB_BACKOFF_MS">): JobsOptions {
  return {
    attempts: config.JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: config.JOB_BACKOFF_MS },
    // Finished jobs are dropped (their effects are in Postgres); failed ones stay until dead-lettered.
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 7 * 86400 },
  };
}

export type Queues = Record<QueueName, Queue> & { close(): Promise<void> };

export function createQueues(connection: Redis, config: Pick<Config, "QUEUE_PREFIX" | "JOB_ATTEMPTS" | "JOB_BACKOFF_MS">): Queues {
  const make = (name: QueueName) => new Queue(name, { connection, prefix: config.QUEUE_PREFIX, defaultJobOptions: defaultJobOptions(config) });
  const queues = { events: make("events"), maintenance: make("maintenance"), agents: make("agents"), emails: make("emails") };
  return { ...queues, close: async () => void (await Promise.all(Object.values(queues).map((q) => q.close()))) };
}

/** Which queue each job goes to. */
export const QUEUE_OF: Record<JobName, QueueName> = {
  "event.process": "events",
  "knowledge.reindex": "events",
  "reminders.scan": "maintenance",
  "health.snapshot": "maintenance",
  "agent.advance": "agents",
  "email.send": "emails",
  "attachments.cleanup": "maintenance",
};

/** BullMQ job ids may not contain ":" in some commands; keep ids to a safe alphabet. */
export const jobId = (...parts: string[]) => parts.join("__").replace(/[^A-Za-z0-9_-]/g, "-");
