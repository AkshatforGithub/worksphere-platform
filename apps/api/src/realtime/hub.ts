/**
 * Real-time fan-out. Writers publish small "something changed" hints to Redis;
 * every API instance subscribes once and forwards them to its own connected
 * browsers. Hints carry ids, never content: the browser re-fetches through the
 * API, so permissions are applied the normal way.
 */
import type { Redis } from "ioredis";
import { EventEmitter } from "node:events";
import { z } from "zod";

export const orgChannel = (orgId: string) => `ws:org:${orgId}`;
export const userChannel = (userId: string) => `ws:user:${userId}`;

export const hintSchema = z.object({
  type: z.string().min(1).max(64),
  eventId: z.string().optional(),
  projectId: z.string().nullable().optional(),
  taskId: z.string().nullable().optional(),
  actorId: z.string().optional(),
  runId: z.string().optional(),
  status: z.string().optional(),
  unread: z.number().int().optional(),
});
export type Hint = z.infer<typeof hintSchema>;

export async function publish(redis: Redis, channel: string, hint: Hint): Promise<void> {
  await redis.publish(channel, JSON.stringify(hint));
}

export class RealtimeHub {
  private readonly emitter = new EventEmitter();
  private started: Promise<void> | null = null;

  constructor(private readonly subscriber: Redis) {
    this.emitter.setMaxListeners(0);
  }

  private start(): Promise<void> {
    this.started ??= (async () => {
      await this.subscriber.psubscribe("ws:*");
      this.subscriber.on("pmessage", (_pattern, channel: string, message: string) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(message);
        } catch {
          return;
        }
        const hint = hintSchema.safeParse(parsed);
        if (hint.success) this.emitter.emit(channel, hint.data);
      });
    })();
    return this.started;
  }

  /** Listens on the given channels; returns a function that stops listening. */
  async subscribe(channels: string[], onHint: (channel: string, hint: Hint) => void): Promise<() => void> {
    await this.start();
    const handlers = channels.map((c) => [c, (h: Hint) => onHint(c, h)] as const);
    for (const [c, h] of handlers) this.emitter.on(c, h);
    return () => {
      for (const [c, h] of handlers) this.emitter.off(c, h);
    };
  }

  listenerCount(channel: string): number {
    return this.emitter.listenerCount(channel);
  }

  async close(): Promise<void> {
    await this.subscriber.quit().catch(() => undefined);
  }
}
