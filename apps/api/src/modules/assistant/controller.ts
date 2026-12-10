import type { Request, Response } from "express";
import { z } from "zod";
import { embedderFromConfig, type Embedder } from "../../ai/embeddings.js";
import type { SourceType } from "../../ai/knowledge.js";
import { allowedTools, inputJsonSchema, outputJsonSchema, TOOL_ERROR_CODES, TOOLS } from "../../ai/tools.js";
import { enforce } from "../../lib/rate-limit.js";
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
    // Per person, checked before any work: limits cost and scraping.
    const limiter = deps.rateLimiter!;
    enforce(limiter, `assistant:minute:${ctx.user.id}`, { limit: deps.config.AI_RATE_LIMIT_PER_MINUTE, windowMs: 60_000 }, "You're asking questions quickly. Wait a moment and try again.");
    enforce(limiter, `assistant:day:${ctx.user.id}`, { limit: deps.config.AI_RATE_LIMIT_PER_DAY, windowMs: 86_400_000 }, "You've reached today's question limit for the assistant.");
    // 404 for other organizations' projects happens here, before streaming starts.
    let embedder: Embedder | null = null;
    try {
      embedder = deps.createEmbedder ? deps.createEmbedder() : embedderFromConfig(deps.config);
    } catch (err) {
      deps.logger.error({ requestId: req.id, err: String(err) }, "embedder setup failed; answering without search");
    }
    const sourceTypes = deps.config.AI_DATA_SOURCES.split(",").map((s) => s.trim()).filter((s): s is SourceType => ["project", "task", "comment"].includes(s));
    const context = await service.prepareAnswer(ctx, req.params.projectId, body, { embedder, logger: deps.logger, sourceTypes });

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
      tools: { allowed: allowedTools(deps.config.AI_TOOLS), proposalTtlMinutes: deps.config.AI_PROPOSAL_TTL_MINUTES, webUrl: deps.config.WEB_URL },
      signal: abort.signal,
      logger: deps.logger,
    })) {
      if (abort.signal.aborted) break;
      write(event);
    }
    res.end();
  },
  confirmAction: async (req: Request<{ id: string }>, res: Response) => {
    service.assertEnabled(deps.config.AI_PROVIDER);
    res.json({ data: await service.confirmAction(ctxOf(req, deps.db), req.params.id, allowedTools(deps.config.AI_TOOLS)) });
  },
  undoAction: async (req: Request<{ id: string }>, res: Response) => {
    service.assertEnabled(deps.config.AI_PROVIDER);
    res.json({ data: await service.undoAction(ctxOf(req, deps.db), req.params.id, allowedTools(deps.config.AI_TOOLS), deps.config.AI_UNDO_MINUTES) });
  },
  /** The tool catalog: what each tool does, its schemas, scope, permission, timeout and error contract. */
  listTools: async (_req: Request, res: Response) => {
    const allowed = allowedTools(deps.config.AI_TOOLS);
    res.json({
      data: {
        tools: Object.values(TOOLS).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          kind: t.kind,
          scope: t.scope,
          permission: t.permission,
          timeoutMs: t.timeoutMs,
          enabled: t.kind === "read" || (allowed as string[]).includes(t.name),
          inputSchema: inputJsonSchema(t, true),
          outputSchema: outputJsonSchema(t),
        })),
        errors: TOOL_ERROR_CODES,
      },
    });
  },
  listActions: async (req: Request, res: Response) => {
    const { projectId } = parse(z.object({ projectId: z.string().min(1).max(64).optional() }), req.query);
    res.json({ data: await service.listActions(ctxOf(req, deps.db), projectId, deps.config.AI_UNDO_MINUTES) });
  },
  rejectAction: async (req: Request<{ id: string }>, res: Response) => {
    res.json({ data: await service.rejectAction(ctxOf(req, deps.db), req.params.id) });
  },
  feedback: async (req: Request<{ id: string }>, res: Response) => {
    const { rating, correction } = parse(feedbackBody, req.body);
    res.json({ data: await service.leaveFeedback(ctxOf(req, deps.db), req.params.id, rating, correction) });
  },
});
