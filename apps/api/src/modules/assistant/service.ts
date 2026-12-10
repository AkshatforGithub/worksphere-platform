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
import { z } from "zod";
import { redactText, StreamRedactor } from "../../ai/safety.js";
import { createTaskArgs, isToolName, TOOLS, type ToolName } from "../../ai/tools.js";
import type { Db } from "../../db/client.js";
import { auditFor } from "../../lib/audit.js";
import { AppError, conflict, forbidden, notFound } from "../../lib/errors.js";
import { can } from "../../lib/permissions.js";
import { createTaskBody } from "../tasks/schemas.js";
import { newId } from "../../lib/ids.js";
import type { Logger } from "../../lib/logger.js";
import type { Ctx } from "../../types.js";
import { getProject } from "../projects/service.js";
import { createTask, listProjectTasks } from "../tasks/service.js";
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

export type ToolPolicy = { allowed: ToolName[]; proposalTtlMinutes: number };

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
          tools: tools.allowed.map((name) => TOOLS[name].spec),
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
 * output is untrusted: the tool must be allowlisted, the arguments must match
 * the schema, the asker must hold the permission, and one proposal per answer.
 */
async function reviewToolCall(ctx: Ctx, call: { name: string; arguments: string }, policy: ToolPolicy & { projectId: string; alreadyProposed: number }): Promise<Review> {
  if (!isToolName(call.name) || !policy.allowed.includes(call.name)) return { ok: false, reason: "not_allowed" };
  if (policy.alreadyProposed >= 1) return { ok: false, reason: "too_many" };
  const tool = TOOLS[call.name];
  if (!can(ctx.user.role, tool.permission)) return { ok: false, reason: "not_permitted" };
  let raw: unknown;
  try {
    raw = JSON.parse(call.arguments || "{}");
  } catch {
    return { ok: false, reason: "invalid_arguments" };
  }
  const parsed = tool.args.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid_arguments" };
  const args = { ...parsed.data, title: redactText(parsed.data.title).text, description: parsed.data.description ? redactText(parsed.data.description).text : undefined };

  // Names, not ids, come from the model; resolve them to a member of this organization only.
  let assigneeId: string | null = null;
  let summary = tool.summarize(args);
  if (args.assigneeName) {
    assigneeId = await repo.findMemberIdByName(ctx.db, ctx.user.orgId, args.assigneeName);
    if (!assigneeId) summary += ` (no member named ${args.assigneeName}, so unassigned)`;
  }
  return { ok: true, args: { ...args, assigneeId }, summary };
}

/**
 * The asker confirms a proposal. Runs as them, with today's permissions, in one
 * transaction with the row locked: a double click or a retry returns the same
 * result instead of creating a second task.
 */
export async function confirmAction(ctx: Ctx, id: string, allowed: ToolName[]) {
  return ctx.db.transaction(async (tx) => {
    const row = await repo.lockAction(tx, ctx.user.orgId, ctx.user.id, id);
    if (!row) throw notFound("Proposal");
    if (row.status === "confirmed") return repo.actionView(row);
    if (row.status !== "proposed") throw conflict(`This proposal was already ${row.status === "rejected" ? "dismissed" : "blocked"}.`);
    if (row.expiresAt.getTime() <= Date.now()) throw conflict("This proposal has expired. Ask the assistant again.");
    if (!isToolName(row.tool) || !allowed.includes(row.tool)) throw forbidden("The assistant can no longer make this change.");
    if (!can(ctx.user.role, TOOLS[row.tool].permission)) throw forbidden();

    const a = createTaskArgs.extend({ assigneeId: z.string().nullable() }).parse(row.args);
    const input = createTaskBody.parse({ title: a.title, description: a.description ?? "", priority: a.priority ?? "medium", dueDate: a.dueDate ?? null, assigneeId: a.assigneeId });
    // Same rules as creating the task by hand: project access, assignee membership, permissions.
    const task = await createTask({ ...ctx, db: tx as unknown as Db }, row.projectId, input);
    const result = { taskId: task.id, key: task.key };
    const updated = await repo.decideAction(tx, id, "confirmed", ctx.user.id, result);
    await auditFor(ctx)(tx, { action: "assistant.action_confirmed", entityType: "assistant_action", entityId: id, before: { tool: row.tool, proposal: row.args }, after: result });
    return repo.actionView(updated);
  });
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
