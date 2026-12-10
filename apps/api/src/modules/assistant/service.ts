/**
 * The project assistant. Authorization and validation happen before any record
 * is read; the model only ever sees one project from the caller's organization.
 * Failures are retried with bounded backoff before the first token, then turned
 * into safe messages; details go to the logs with the request id.
 */
import { buildProjectContext, extractCitations, type ContextNote } from "../../ai/context.js";
import type { Embedder } from "../../ai/embeddings.js";
import { indexProject, retrieve, type SourceType } from "../../ai/knowledge.js";
import { ACTIVE_ASSISTANT_PROMPT, PROMPTS } from "../../ai/prompts/index.js";
import { ProviderError, type ChatProvider } from "../../ai/providers.js";
import { redactText, StreamRedactor } from "../../ai/safety.js";
import { isToolName, toolSpec, TOOLS, type ToolName, type WriteTool } from "../../ai/tools.js";
import { recordInvocation } from "../../ai/tool-runner.js";
import type { Db } from "../../db/client.js";
import { auditFor } from "../../lib/audit.js";
import { AppError, conflict, forbidden, notFound } from "../../lib/errors.js";
import { can } from "../../lib/permissions.js";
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
  search: { embedder: Embedder | null; logger: Logger; sourceTypes?: SourceType[] },
  today = new Date().toISOString().slice(0, 10),
) {
  // getProject is the authorization check: another organization's project is a 404 here.
  const project = await getProject(ctx, projectId);
  const tasks = await listProjectTasks(ctx, projectId, { sort: "number", page: 1, pageSize: 200 });
  const context = buildProjectContext(project, tasks.data, today, await findNotes(ctx, projectId, body, search));
  // Records can contain emails or pasted secrets; the provider gets them redacted.
  return { ...context, text: redactText(context.text).text };
}

/**
 * Notes relevant to the question. Search is an extra: if indexing or the
 * embedding provider fails, the assistant answers from the task list alone.
 */
async function findNotes(ctx: Ctx, projectId: string, body: AskBody, { embedder, logger, sourceTypes }: { embedder: Embedder | null; logger: Logger; sourceTypes?: SourceType[] }): Promise<ContextNote[]> {
  if (!embedder) return [];
  const question = body.messages.at(-1)!.content;
  try {
    const started = Date.now();
    const sync = await indexProject(ctx.db, embedder, ctx.user.orgId, projectId);
    const found = await retrieve(ctx.db, embedder, { orgId: ctx.user.orgId, projectId, role: ctx.user.role, query: question, sourceTypes });
    logger.info({ requestId: ctx.requestId, projectId, ...sync, notes: found.length, ms: Date.now() - started }, "assistant search");
    return found.map((c) => ({ ref: c.sourceRef, sourceType: c.sourceType, text: c.content, score: c.score }));
  } catch (err) {
    logger.warn({ requestId: ctx.requestId, projectId, err: String(err) }, "assistant search failed; answering without notes");
    return [];
  }
}

export type ToolPolicy = { allowed: ToolName[]; proposalTtlMinutes: number; webUrl?: string };

export async function* streamAnswer(
  ctx: Ctx,
  args: {
    projectId: string;
    body: AskBody;
    context: Awaited<ReturnType<typeof prepareAnswer>>;
    provider: ChatProvider;
    limits: AssistantLimits;
    tools: ToolPolicy;
    signal: AbortSignal;
    logger: Logger;
  },
): AsyncGenerator<StreamEvent> {
  const { provider, limits, context, signal, logger, tools } = args;
  const prompt = PROMPTS[ACTIVE_ASSISTANT_PROMPT];
  const answerId = newId("ans");
  const started = Date.now();
  const deadline = AbortSignal.timeout(limits.timeoutMs);
  const combined = AbortSignal.any([signal, deadline]);
  const redactor = new StreamRedactor();
  // Personal data and secrets in the question or history never reach the provider.
  const messages = args.body.messages.map((m) => ({ ...m, content: redactText(m.content).text }));
  let attempts = 0;
  let received = "";
  let shown = "";
  const calls: { name: string; arguments: string }[] = [];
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
          messages,
          context,
          maxOutputTokens: limits.maxOutputTokens,
          signal: combined,
          tools: tools.allowed.map((name) => toolSpec(TOOLS[name])),
        })) {
          if (combined.aborted) break;
          if (chunk.type === "usage") usage = { inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens };
          else if (chunk.type === "tool_call") calls.push(chunk);
          else {
            received += chunk.text;
            if (received.length > ANSWER_MAX) throw new ProviderError("bad_response", "answer too long");
            const safe = redactor.push(chunk.text);
            if (safe) {
              shown += safe;
              yield { type: "delta", text: safe };
            }
          }
        }
        break;
      } catch (err) {
        // Only retry before anything reached the user, and only for temporary failures.
        const retry = err instanceof ProviderError && err.retryable && received === "" && calls.length === 0 && attempts <= limits.maxRetries && !combined.aborted;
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
    const tail = redactor.end();
    if (tail) {
      shown += tail;
      yield { type: "delta", text: tail };
    }
    if (!shown.trim() && calls.length === 0) throw new ProviderError("bad_response", "empty answer");

    const { citations, unknownKeys } = extractCitations(shown, context.sources);
    await save("completed", null, citations);

    let blockedActions = 0;
    let proposed = 0;
    for (const call of calls) {
      const review = await reviewToolCall(ctx, call, { ...tools, projectId: args.projectId, alreadyProposed: proposed });
      const action = await repo.insertAction(ctx.db, {
        id: newId("act"),
        orgId: ctx.user.orgId,
        projectId: args.projectId,
        answerId,
        proposedFor: ctx.user.id,
        tool: call.name.slice(0, 64),
        expiresAt: new Date(Date.now() + tools.proposalTtlMinutes * 60_000),
        ...(review.ok
          ? { status: "proposed", args: review.args, summary: review.summary }
          : { status: "blocked", args: { raw: call.arguments.slice(0, 500) }, summary: `Blocked ${call.name.slice(0, 64)}`, blockReason: review.reason }),
      });
      if (!review.ok) {
        blockedActions += 1;
        logger.warn({ requestId: ctx.requestId, answerId, tool: call.name.slice(0, 64), reason: review.reason }, "assistant tool call blocked");
        continue;
      }
      proposed += 1;
      yield { type: "proposal", actionId: action.id, tool: action.tool, summary: action.summary, args: action.args, expiresAt: action.expiresAt.toISOString() };
    }
    yield { type: "done", citations, unknownKeys, redacted: [...redactor.kinds], blockedActions };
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

type Review = { ok: true; args: Record<string, unknown>; summary: string } | { ok: false; reason: "not_allowed" | "invalid_arguments" | "not_permitted" | "too_many" };

/**
 * Decides whether a tool call from the model may become a proposal. The model's
 * output is untrusted: the tool must be an allowlisted write tool, the asker
 * must hold its permission, the arguments must match its schema and resolve
 * inside this project, and there is one proposal per answer.
 */
async function reviewToolCall(ctx: Ctx, call: { name: string; arguments: string }, policy: ToolPolicy & { projectId: string; alreadyProposed: number }): Promise<Review> {
  const started = Date.now();
  const review = await (async (): Promise<Review> => {
    if (!isToolName(call.name) || !policy.allowed.includes(call.name) || TOOLS[call.name].kind !== "write") return { ok: false, reason: "not_allowed" };
    if (policy.alreadyProposed >= 1) return { ok: false, reason: "too_many" };
    const tool = TOOLS[call.name] as WriteTool;
    if (tool.permission && !can(ctx.user.role, tool.permission)) return { ok: false, reason: "not_permitted" };
    let raw: unknown;
    try {
      raw = JSON.parse(call.arguments || "{}");
    } catch {
      return { ok: false, reason: "invalid_arguments" };
    }
    const parsed = tool.input.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: "invalid_arguments" };
    try {
      return { ok: true, ...(await tool.prepare({ ...ctx, embedder: null, webUrl: policy.webUrl ?? "" }, parsed.data, policy.projectId)) };
    } catch (err) {
      // e.g. a task key that isn't in this project: the call is refused, not guessed.
      if (err instanceof AppError && (err.code === "NOT_FOUND" || err.code === "VALIDATION")) return { ok: false, reason: "invalid_arguments" };
      throw err;
    }
  })();
  const kind = isToolName(call.name) ? TOOLS[call.name].kind : "write";
  await recordInvocation(ctx.db, { ...ctx, embedder: null, webUrl: "" }, { tool: call.name, kind, channel: "assistant", outcome: review.ok ? "ok" : "error", errorCode: review.ok ? undefined : review.reason.toUpperCase(), ms: Date.now() - started });
  return review;
}

const writeTool = (name: string, allowed: ToolName[]) => {
  if (!isToolName(name) || !allowed.includes(name) || TOOLS[name].kind !== "write") throw forbidden("The assistant can no longer make this change.");
  return TOOLS[name] as WriteTool;
};

/**
 * The asker confirms a proposal. Runs as them, with today's permissions, in one
 * transaction with the row locked: a double click or a retry returns the same
 * result instead of making the change twice.
 */
export async function confirmAction(ctx: Ctx, id: string, allowed: ToolName[]) {
  return ctx.db.transaction(async (tx) => {
    const row = await repo.lockAction(tx, ctx.user.orgId, ctx.user.id, id);
    if (!row) throw notFound("Proposal");
    if (row.status === "confirmed") return repo.actionView(row);
    if (row.status !== "proposed") throw conflict(`This proposal was already ${row.status === "rejected" ? "dismissed" : row.status}.`);
    if (row.expiresAt.getTime() <= Date.now()) throw conflict("This proposal has expired. Ask the assistant again.");
    const tool = writeTool(row.tool, allowed);
    if (tool.permission && !can(ctx.user.role, tool.permission)) throw forbidden();
    // Same services and rules as doing it by hand: project access, membership, permissions, activity.
    const result = await tool.execute({ ...ctx, db: tx as unknown as Db }, row.args, row.projectId, row.id);
    const updated = await repo.decideAction(tx, id, "confirmed", ctx.user.id, result);
    await auditFor(ctx)(tx, { action: "assistant.action_confirmed", entityType: "assistant_action", entityId: id, before: { tool: row.tool, source: row.source, proposal: row.args }, after: result });
    return repo.actionView(updated);
  });
}

/**
 * Compensating action: the person who confirmed a change takes it back within
 * AI_UNDO_MINUTES. Refused (409) when someone has built on the change since,
 * e.g. the created task was edited. Audited like the confirmation.
 */
export async function undoAction(ctx: Ctx, id: string, allowed: ToolName[], undoMinutes: number) {
  return ctx.db.transaction(async (tx) => {
    const row = await repo.lockAction(tx, ctx.user.orgId, ctx.user.id, id);
    if (!row) throw notFound("Proposal");
    if (row.status === "undone") return repo.actionView(row);
    if (row.status !== "confirmed" || !row.result) throw conflict("Only a confirmed change can be undone.");
    if (!row.decidedAt || row.decidedAt.getTime() + undoMinutes * 60_000 <= Date.now()) throw conflict("It's too late to undo this change from here. Change it by hand instead.");
    const tool = writeTool(row.tool, allowed);
    await tool.undo({ ...ctx, db: tx as unknown as Db }, row.result);
    const updated = await repo.markUndone(tx, id);
    await auditFor(ctx)(tx, { action: "assistant.action_undone", entityType: "assistant_action", entityId: id, before: { tool: row.tool, result: row.result } });
    return repo.actionView(updated);
  });
}

/** The caller's open proposals and recent confirmations (still undoable), for one project or all. */
export async function listActions(ctx: Ctx, projectId: string | undefined, undoMinutes: number) {
  const rows = await repo.listOpenActions(ctx.db, ctx.user.orgId, ctx.user.id, projectId, undoMinutes);
  return rows.map((r) => ({ ...repo.actionView(r), projectId: r.projectId, source: r.source, expiresAt: r.expiresAt.toISOString(), createdAt: r.createdAt.toISOString(), undoUntil: r.status === "confirmed" && r.decidedAt ? new Date(r.decidedAt.getTime() + undoMinutes * 60_000).toISOString() : null }));
}

export async function rejectAction(ctx: Ctx, id: string) {
  return ctx.db.transaction(async (tx) => {
    const row = await repo.lockAction(tx, ctx.user.orgId, ctx.user.id, id);
    if (!row) throw notFound("Proposal");
    if (row.status === "rejected") return repo.actionView(row);
    if (row.status !== "proposed") throw conflict(`This proposal was already ${row.status}.`);
    const updated = await repo.decideAction(tx, id, "rejected", ctx.user.id, null);
    await auditFor(ctx)(tx, { action: "assistant.action_rejected", entityType: "assistant_action", entityId: id, before: { tool: row.tool, proposal: row.args } });
    return repo.actionView(updated);
  });
}

export async function leaveFeedback(ctx: Ctx, answerId: string, rating: "up" | "down", correction: string | null) {
  const row = await repo.saveFeedback(ctx.db, ctx.user.orgId, ctx.user.id, answerId, rating, correction);
  if (!row) throw notFound("Answer");
  return row;
}

export function assertEnabled(provider: string) {
  if (provider === "off") throw new AppError("UNAVAILABLE", "The assistant is turned off.");
}
