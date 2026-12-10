/**
 * Outbox dispatcher. `activity_events` rows are written in the same transaction
 * as the change they describe; this loop hands each one to the queues exactly
 * once in effect:
 *
 *   - rows are claimed with FOR UPDATE SKIP LOCKED, so several workers can run
 *     side by side without taking the same row;
 *   - the job id is the event id, so if a crash happens after enqueueing but
 *     before the row is marked, the second enqueue is ignored by BullMQ;
 *   - a row is marked dispatched only in the transaction that enqueued it, so
 *     if Redis is down nothing is marked and the next pass tries again.
 *
 * It wakes on Postgres NOTIFY (sent by a trigger on insert) and also polls, so a
 * dropped notification only delays an event.
 */
import type { Pool, PoolClient } from "pg";
import type { Redis } from "ioredis";
import type { Logger } from "../lib/logger.js";
import { orgChannel, publish } from "../realtime/hub.js";
import { jobId, type Queues } from "./queues.js";

const BATCH = 100;

type Row = { id: string; org_id: string; project_id: string | null; task_id: string | null; actor_id: string; type: string };

export class OutboxDispatcher {
  private listener: PoolClient | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    private readonly pool: Pool,
    private readonly queues: Pick<Queues, "events">,
    private readonly publisher: Redis,
    private readonly logger: Logger,
    private readonly pollMs: number,
  ) {}

  async start(): Promise<void> {
    this.listener = await this.pool.connect();
    this.listener.on("notification", () => void this.kick());
    this.listener.on("error", (err) => this.logger.warn({ err: err.message }, "outbox listener error"));
    await this.listener.query("LISTEN activity_events");
    const loop = () => {
      if (this.stopped) return;
      this.timer = setTimeout(async () => {
        await this.kick();
        loop();
      }, this.pollMs);
    };
    loop();
    await this.kick();
  }

  /** Runs a dispatch pass now, or right after the current one if one is in progress. */
  async kick(): Promise<number> {
    if (this.stopped) return 0;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      let total = 0;
      do {
        this.again = false;
        let n: number;
        do {
          n = await this.dispatchBatch().catch((err: Error) => {
            this.logger.warn({ err: err.message }, "outbox dispatch failed; will retry");
            return 0;
          });
          total += n;
        } while (n === BATCH && !this.stopped);
      } while (this.again && !this.stopped);
      return total;
    })().finally(() => (this.running = null));
    return this.running;
  }

  async dispatchBatch(): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<Row>(
        `select id, org_id, project_id, task_id, actor_id, type from activity_events
          where dispatched_at is null order by created_at, id limit $1 for update skip locked`,
        [BATCH],
      );
      if (rows.length === 0) {
        await client.query("COMMIT");
        return 0;
      }
      await this.queues.events.addBulk(rows.map((r) => ({ name: "event.process", data: { eventId: r.id }, opts: { jobId: jobId("event", r.id) } })));
      await client.query("update activity_events set dispatched_at = now() where id = any($1)", [rows.map((r) => r.id)]);
      await client.query("COMMIT");
      // Live hints are best effort and sent after commit: a lost hint just means a later refresh.
      await Promise.all(
        rows.map((r) =>
          publish(this.publisher, orgChannel(r.org_id), { type: r.type, eventId: r.id, projectId: r.project_id, taskId: r.task_id, actorId: r.actor_id }).catch(() => undefined),
        ),
      );
      this.logger.debug({ count: rows.length }, "outbox dispatched");
      return rows.length;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
    if (this.listener) {
      await this.listener.query("UNLISTEN activity_events").catch(() => undefined);
      this.listener.release();
      this.listener = null;
    }
  }
}
