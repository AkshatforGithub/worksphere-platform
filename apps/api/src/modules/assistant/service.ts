/**
 * The project assistant. Authorization and validation happen before any record
 * is read; the model only ever sees one project from the caller's organization.
 * Failures are retried with bounded backoff before the first token, then turned
 * into safe messages; details go to the logs with the request id.
 */
import { buildProjectContext, extractCitations, type ContextNote } from "../../ai/context.js";
import type { Embedder } from "../../ai/embeddings.js";
import { indexProject, retrieve } from "../../ai/knowledge.js";
import { ACTIVE_ASSISTANT_PROMPT, PROMPTS } from "../../ai/prompts/index.js";
import { ProviderError, type ChatProvider } from "../../ai/providers.js";
import { AppError, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import type { Logger } from "../../lib/logger.js";
import type { Ctx } from "../../types.js";
import { getProject } from "../projects/service.js";
import { listProjectTasks } from "../tasks/service.js";
import * as repo from "./repository.js";
import type { AskBody, StreamEvent } from "./schemas.js";

export const SAFE_MESSAGES = {
  UNAVAILABLE: "The assistant is unavailable right now. Everything else in WorkSphere works as usual.",
  TIMEOUT: "The assistant took too long to answer. Try again or ask a shorter question.",
  BAD_OUTPUT: "The assistant gave an answer we couldn't use. Try asking again.",
} as const;
const ANSWER_MAX = 8000;

export type AssistantLimits = { timeoutMs: number; maxOutputTokens: number; maxRetries: number; backoffMs?: number };

export async function prepareAnswer(
  ctx: Ctx,
  projectId: string,
  body: AskBody,
  search: { embedder: Embedder | null; logger: Logger },
  today = new Date().toISOString().slice(0, 10),
) {
  // getProject is the authorization check: another organization's project is a 404 here.
  const project = await getProject(ctx, projectId);
  const tasks = await listProjectTasks(ctx, projectId, { sort: "number", page: 1, pageSize: 200 });
  return buildProjectContext(project, tasks.data, today, await findNotes(ctx, projectId, body, search));
}

/**
 * Notes relevant to the question. Search is an extra: if indexing or the
 * embedding provider fails, the assistant answers from the task list alone.
 */
async function findNotes(ctx: Ctx, projectId: string, body: AskBody, { embedder, logger }: { embedder: Embedder | null; logger: Logger }): Promise<ContextNote[]> {
  if (!embedder) return [];
  const question = body.messages.at(-1)!.content;
  try {
    const started = Date.now();
    const sync = await indexProject(ctx.db, embedder, ctx.user.orgId, projectId);
    const found = await retrieve(ctx.db, embedder, { orgId: ctx.user.orgId, projectId, role: ctx.user.role, query: question });
    logger.info({ requestId: ctx.requestId, projectId, ...sync, notes: found.length, ms: Date.now() - started }, "assistant search");
    return found.map((c) => ({ ref: c.sourceRef, sourceType: c.sourceType, text: c.content, score: c.score }));
  } catch (err) {
    logger.warn({ requestId: ctx.requestId, projectId, err: String(err) }, "assistant search failed; answering without notes");
    return [];
  }
}

export async function* streamAnswer(
  ctx: Ctx,
  args: {
    projectId: string;
    body: AskBody;
    context: Awaited<ReturnType<typeof prepareAnswer>>;
    provider: ChatProvider;
    limits: AssistantLimits;
    signal: AbortSignal;
    logger: Logger;
  },
): AsyncGenerator<StreamEvent> {
  const { provider, limits, context, signal, logger } = args;
  const prompt = PROMPTS[ACTIVE_ASSISTANT_PROMPT];
  const answerId = newId("ans");
  const started = Date.now();
  const deadline = AbortSignal.timeout(limits.timeoutMs);
  const combined = AbortSignal.any([signal, deadline]);
  let attempts = 0;
  let answer = "";
  let usage: { inputTokens: number; outputTokens: number } | null = null;

  const save = (status: "completed" | "failed" | "cancelled", errorKind: string | null, citedKeys: string[] = []) =>
    repo.insertAnswer(ctx.db, {
      id: answerId,
      orgId: ctx.user.orgId,
      projectId: args.projectId,
      userId: ctx.user.id,
      requestId: ctx.requestId,
      provider: provider.name,
      model: provider.model,
      promptVersion: prompt.version,
      status,
      attempts,
      latencyMs: Date.now() - started,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      citedKeys,
      errorKind,
    });

  yield {
    type: "meta",
    answerId,
    requestId: ctx.requestId,
    model: provider.model,
    provider: provider.name,
    promptVersion: prompt.version,
    sources: context.sources,
    notes: context.notes.map((n) => ({ ref: n.ref, sourceType: n.sourceType, score: Math.round(n.score * 1000) / 1000 })),
  };

  try {
    while (true) {
      attempts += 1;
      try {
        for await (const chunk of provider.stream({
          system: prompt.render(context),
          messages: args.body.messages,
          context,
          maxOutputTokens: limits.maxOutputTokens,
          signal: combined,
        })) {
          if (combined.aborted) break;
          if (chunk.type === "usage") usage = { inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens };
          else {
            answer += chunk.text;
            if (answer.length > ANSWER_MAX) throw new ProviderError("bad_response", "answer too long");
            yield { type: "delta", text: chunk.text };
          }
        }
        break;
      } catch (err) {
        // Only retry before anything reached the user, and only for temporary failures.
        const retry = err instanceof ProviderError && err.retryable && answer === "" && attempts <= limits.maxRetries && !combined.aborted;
        if (!retry) throw err;
        const wait = Math.min(2000, (limits.backoffMs ?? 300) * 2 ** (attempts - 1)) * (0.75 + Math.random() * 0.5);
        logger.warn({ requestId: ctx.requestId, answerId, attempt: attempts, kind: err.kind }, "assistant retry");
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }

    if (signal.aborted) {
      await save("cancelled", null);
      return;
    }
    if (deadline.aborted) throw new ProviderError("unavailable", "timeout");
    if (!answer.trim()) throw new ProviderError("bad_response", "empty answer");

    const { citations, unknownKeys } = extractCitations(answer, context.sources);
    await save("completed", null, citations);
    yield { type: "done", citations, unknownKeys };
  } catch (err) {
    if (signal.aborted) {
      await save("cancelled", null);
      return;
    }
    const code = deadline.aborted ? "TIMEOUT" : err instanceof ProviderError && err.kind === "bad_response" ? "BAD_OUTPUT" : "UNAVAILABLE";
    await save("failed", err instanceof ProviderError ? err.kind : "internal");
    logger.error({ requestId: ctx.requestId, answerId, attempts, error: err instanceof ProviderError ? `${err.kind}: ${err.detail}` : String(err) }, "assistant failed");
    yield { type: "error", code, message: SAFE_MESSAGES[code] };
  }
}

export async function leaveFeedback(ctx: Ctx, answerId: string, rating: "up" | "down", correction: string | null) {
  const row = await repo.saveFeedback(ctx.db, ctx.user.orgId, ctx.user.id, answerId, rating, correction);
  if (!row) throw notFound("Answer");
  return row;
}

export function assertEnabled(provider: string) {
  if (provider === "off") throw new AppError("UNAVAILABLE", "The assistant is turned off.");
}
