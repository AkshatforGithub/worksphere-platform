/**
 * Everything a worker process runs: the outbox dispatcher, one BullMQ worker per
 * queue, and the schedules. Used by src/worker.ts and, in-process, by tests.
 *
 * Restart safety: BullMQ holds a lock on each active job; if a worker dies the
 * lock expires and another worker picks the job up again ("stalled"). That is
 * why every processor is idempotent.
 */
import { UnrecoverableError, Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { createAnalyticsClient, type AnalyticsClient } from "../lib/analytics-client.js";
import type { Logger } from "../lib/logger.js";
import { indexProject } from "../ai/knowledge.js";
import { embedderFromConfig, type Embedder } from "../ai/embeddings.js";
import { advanceRun, type AgentDeps } from "../modules/agents/engine.js";
import { isFinalFailure, recordDeadLetter } from "./dead-letter.js";
import { OutboxDispatcher } from "./dispatcher.js";
import { processEvent } from "./processors/events.js";
import { cleanupAttachments, scanReminders, snapshotHealth } from "./processors/maintenance.js";
import { sendEmail } from "./processors/email.js";
import { emailSenderFromConfig, type EmailSender } from "../integrations/email.js";
import { storageFromConfig, type ObjectStore } from "../integrations/storage.js";
import { createQueues, jobId, payloads, QUEUES, type JobName, type QueueName, type Queues } from "./queues.js";

export type RuntimeDeps = {
  db: Db;
  pool: Pool;
  config: Config;
  logger: Logger;
  connection: Redis;
  publisher: Redis;
  analytics?: AnalyticsClient;
  embedder?: Embedder;
  agent?: Partial<AgentDeps>;
  /** Overridable in tests; by default built from config (EMAIL_DRIVER, STORAGE_DRIVER). */
  emailSender?: EmailSender | null;
  store?: ObjectStore | null;
  /** Overrides, for tests: replace a processor (e.g. one that always fails). */
  processors?: Partial<Record<JobName, (data: unknown, job: Job) => Promise<unknown>>>;
  schedules?: boolean;
};

const today = () => new Date().toISOString().slice(0, 10);

export async function startRuntime(deps: RuntimeDeps) {
  const { db, config, logger } = deps;
  const queues: Queues = createQueues(deps.connection, config);
  const analytics = deps.analytics ?? createAnalyticsClient(config, logger);
  const embedder = deps.embedder ?? embedderFromConfig(config);
  const agentDeps: AgentDeps = { db, pool: deps.pool, config, logger, queues, publisher: deps.publisher, analytics, ...deps.agent };

  const sender = deps.emailSender !== undefined ? deps.emailSender : emailSenderFromConfig(config, logger);
  const store = deps.store !== undefined ? deps.store : storageFromConfig(config);
  // Without a sender nothing is queued, so switching email off doesn't pile up rows.
  const mail = sender ? { webUrl: config.WEB_URL.replace(/\/+$/, "") } : undefined;

  const processors: Record<JobName, (data: never, job: Job) => Promise<unknown>> = {
    "event.process": (d: { eventId: string }) => processEvent({ db, publisher: deps.publisher, queues, mail }, d.eventId),
    "knowledge.reindex": (d: { orgId: string; projectId: string }) => indexProject(db, embedder, d.orgId, d.projectId),
    "reminders.scan": () => scanReminders({ db, publisher: deps.publisher, queues, mail }, today()),
    "email.send": (d: { deliveryId: string }) => sendEmail({ db, sender, timeoutMs: config.EMAIL_TIMEOUT_MS, logger }, d.deliveryId),
    "attachments.cleanup": () => cleanupAttachments({ db, store, logger }),
    "health.snapshot": () => snapshotHealth({ db, analytics, logger }, today()),
    "agent.advance": (d: { runId: string }) => advanceRun(agentDeps, d.runId),
    ...(deps.processors as object),
  };

  const handle = async (job: Job) => {
    const name = job.name as JobName;
    const schema = payloads[name];
    if (!schema) throw new UnrecoverableError(`unknown job ${job.name}`);
    const parsed = schema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError(`invalid payload for ${job.name}`);
    const started = Date.now();
    const result = await processors[name](parsed.data as never, job);
    logger.info({ queue: job.queueName, job: name, jobId: job.id, attempt: job.attemptsMade + 1, ms: Date.now() - started }, "job done");
    return result;
  };

  const workers = (Object.values(QUEUES) as QueueName[]).map((queue) => {
    const worker = new Worker(queue, handle, {
      connection: deps.connection.duplicate(),
      prefix: config.QUEUE_PREFIX,
      concurrency: config.WORKER_CONCURRENCY,
      // A job whose worker vanished is retried after 30s; give up after 2 stalls (then it fails normally).
      lockDuration: 30_000,
      maxStalledCount: 2,
    });
    worker.on("failed", (job, err) => {
      if (!job) return;
      const final = isFinalFailure(job, err);
      logger.warn({ queue, job: job.name, jobId: job.id, attempt: job.attemptsMade, final, err: err.message }, "job failed");
      if (final) void recordDeadLetter(db, queue, job, err).catch((e: Error) => logger.error({ err: e.message }, "could not record dead letter"));
    });
    worker.on("error", (err) => logger.error({ queue, err: err.message }, "worker error"));
    return worker;
  });

  if (deps.schedules !== false) {
    await queues.maintenance.upsertJobScheduler("reminders", { every: config.REMINDER_EVERY_MINUTES * 60_000 }, { name: "reminders.scan", data: {} });
    await queues.maintenance.upsertJobScheduler("attachments-cleanup", { every: 3600_000 }, { name: "attachments.cleanup", data: {} });
    await queues.maintenance.upsertJobScheduler("health-snapshot", { pattern: "15 2 * * *", tz: "UTC" }, { name: "health.snapshot", data: {} });
  }

  // Runs a crash left between nodes (worker killed mid-job, job dead-lettered) are picked up again.
  // Advancing is idempotent and locked per run, so a duplicate nudge is harmless.
  const { rows: stuck } = await deps.pool.query<{ id: string }>(
    `select id from agent_runs where status in ('queued', 'gathering', 'planning', 'executing') and updated_at < now() - interval '2 minutes'`,
  );
  for (const r of stuck) await queues.agents.add("agent.advance", { runId: r.id }, { jobId: jobId("agent", r.id, "resume", String(Date.now())) });
  if (stuck.length) logger.info({ runs: stuck.length }, "resuming agent runs");

  const dispatcher = new OutboxDispatcher(deps.pool, queues, deps.publisher, logger, config.OUTBOX_POLL_MS);
  await dispatcher.start();
  logger.info({ queues: Object.values(QUEUES), concurrency: config.WORKER_CONCURRENCY }, "worker started");

  return {
    queues,
    workers,
    dispatcher,
    /** Graceful stop: no new work is taken, running jobs finish, then connections close. */
    async close() {
      await dispatcher.stop();
      await Promise.all(workers.map((w) => w.close()));
      await queues.close();
      logger.info("worker stopped");
    },
  };
}
