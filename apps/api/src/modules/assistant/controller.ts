import type { Request, Response } from "express";
import { embedderFromConfig, type Embedder } from "../../ai/embeddings.js";
import { providerFromConfig, type ChatProvider } from "../../ai/providers.js";
import { ctxOf } from "../../lib/context.js";
import { parse } from "../../middleware/validate.js";
import type { Deps } from "../../types.js";
import { askBody, feedbackBody, streamEvent, type StreamEvent } from "./schemas.js";
import * as service from "./service.js";

export const assistantController = (deps: Deps) => ({
  /** Streams NDJSON events: meta, delta..., then done or error. */
  ask: async (req: Request<{ projectId: string }>, res: Response) => {
    service.assertEnabled(deps.config.AI_PROVIDER);
    const ctx = ctxOf(req, deps.db);
    const body = parse(askBody, req.body);
    // 404 for other organizations' projects happens here, before streaming starts.
    let embedder: Embedder | null = null;
    try {
      embedder = deps.createEmbedder ? deps.createEmbedder() : embedderFromConfig(deps.config);
    } catch (err) {
      deps.logger.error({ requestId: req.id, err: String(err) }, "embedder setup failed; answering without search");
    }
    const context = await service.prepareAnswer(ctx, req.params.projectId, body, { embedder, logger: deps.logger });

    let provider: ChatProvider | null = null;
    try {
      provider = deps.createChatProvider ? deps.createChatProvider() : providerFromConfig(deps.config);
    } catch (err) {
      deps.logger.error({ requestId: req.id, err: String(err) }, "assistant provider setup failed");
    }

    res.status(200).set({ "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
    const write = (event: StreamEvent) => res.write(`${JSON.stringify(streamEvent.parse(event))}\n`);
    if (!provider) {
      write({ type: "error", code: "UNAVAILABLE", message: service.SAFE_MESSAGES.UNAVAILABLE });
      return res.end();
    }

    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });
    for await (const event of service.streamAnswer(ctx, {
      projectId: req.params.projectId,
      body,
      context,
      provider,
      limits: { timeoutMs: deps.config.AI_TIMEOUT_MS, maxOutputTokens: deps.config.AI_MAX_OUTPUT_TOKENS, maxRetries: deps.config.AI_MAX_RETRIES },
      signal: abort.signal,
      logger: deps.logger,
    })) {
      if (abort.signal.aborted) break;
      write(event);
    }
    res.end();
  },
  feedback: async (req: Request<{ id: string }>, res: Response) => {
    const { rating, correction } = parse(feedbackBody, req.body);
    res.json({ data: await service.leaveFeedback(ctxOf(req, deps.db), req.params.id, rating, correction) });
  },
});
