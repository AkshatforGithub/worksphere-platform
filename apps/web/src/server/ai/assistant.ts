/**
 * The project assistant: loads the caller's project records, asks the model,
 * and yields a stream of events for the UI. Authorization happens before any
 * record is read; the model only ever sees one project from the caller's own
 * organization.
 */
import "server-only";
import { z } from "zod";
import { findProjectRecords } from "@/server/data/workspace";
import { db, newId } from "@/server/mock/db";
import type { SessionUser } from "@/server/auth/session";
import { getAiConfig, type AiConfig } from "./config";
import { buildProjectContext, type AssistantSource } from "./context";
import { ASSISTANT_PROMPT_VERSION, buildSystemPrompt } from "./prompts";
import { createProvider, ProviderError, type ChatProvider } from "./providers";

export const QUESTION_MAX = 1000;
const HISTORY_MAX = 12;

export const assistantRequestSchema = z
  .object({
    projectId: z.string().min(1).max(64),
    messages: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string().trim().min(1, "Message is empty").max(4000, "Message is too long"),
        }),
      )
      .min(1)
      .max(HISTORY_MAX, `At most ${HISTORY_MAX} messages of history`),
  })
  .refine((r) => r.messages.at(-1)?.role === "user", { message: "The last message must be a question", path: ["messages"] })
  .refine((r) => (r.messages.at(-1)?.content.length ?? 0) <= QUESTION_MAX, {
    message: `Questions can be at most ${QUESTION_MAX} characters`,
    path: ["messages"],
  });

export type AssistantRequest = z.infer<typeof assistantRequestSchema>;

export type AssistantEvent =
  | { type: "meta"; answerId: string; sources: AssistantSource[]; model: string; provider: string; promptVersion: string }
  | { type: "delta"; text: string }
  | { type: "done" }
  | { type: "error"; message: string };

export const SAFE_MESSAGES = {
  unavailable: "The assistant is unavailable right now. Everything else in WorkSphere works as usual.",
  timeout: "The assistant took too long to answer. Try again or ask a shorter question.",
} as const;

export type RunOptions = {
  user: SessionUser & { orgId: string };
  request: AssistantRequest;
  signal: AbortSignal;
  config?: AiConfig;
  provider?: ChatProvider;
  today?: string;
};

/** Returns null when the project isn't in the caller's organization (reported as 404). */
export function prepareAssistant({ user, request, config = getAiConfig(), provider, today }: Omit<RunOptions, "signal">) {
  const records = findProjectRecords(user.orgId, request.projectId);
  if (!records) return null;
  const context = buildProjectContext(records.project, records.tasks, today ?? new Date().toISOString().slice(0, 10));

  return async function* run(signal: AbortSignal): AsyncGenerator<AssistantEvent> {
    const started = Date.now();
    const answerId = newId("ans");
    let model: ChatProvider;
    try {
      model = provider ?? createProvider(config);
    } catch (err) {
      log("provider_setup_failed", answerId, err);
      yield { type: "error", message: SAFE_MESSAGES.unavailable };
      return;
    }

    const record = {
      id: answerId,
      orgId: user.orgId,
      projectId: records.project.id,
      userId: user.id,
      provider: model.name,
      model: model.model,
      promptVersion: ASSISTANT_PROMPT_VERSION,
      status: "completed" as const,
      latencyMs: 0,
      createdAt: new Date().toISOString(),
      feedback: null,
    };
    const finish = (status: "completed" | "failed" | "cancelled") =>
      db.assistantAnswers.push({ ...record, status, latencyMs: Date.now() - started });

    yield {
      type: "meta",
      answerId,
      sources: context.sources,
      model: model.model,
      provider: model.name,
      promptVersion: ASSISTANT_PROMPT_VERSION,
    };

    const timeout = AbortSignal.timeout(config.timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    try {
      for await (const text of model.stream({
        system: buildSystemPrompt(context),
        messages: request.messages,
        context,
        maxOutputTokens: config.maxOutputTokens,
        signal: combined,
      })) {
        if (combined.aborted) break;
        yield { type: "delta", text };
      }
      if (signal.aborted) {
        finish("cancelled");
        return;
      }
      if (timeout.aborted) throw new ProviderError("unavailable", "timeout");
      finish("completed");
      yield { type: "done" };
    } catch (err) {
      if (signal.aborted) {
        finish("cancelled");
        return;
      }
      finish("failed");
      log("provider_failed", answerId, err);
      yield { type: "error", message: timeout.aborted ? SAFE_MESSAGES.timeout : SAFE_MESSAGES.unavailable };
    }
  };
}

function log(event: string, answerId: string, err: unknown) {
  // Details stay in server logs; users only ever see SAFE_MESSAGES.
  const detail = err instanceof ProviderError ? `${err.kind}: ${err.detail}` : err instanceof Error ? err.name : "unknown";
  console.error(JSON.stringify({ level: "error", event: `assistant.${event}`, answerId, detail }));
}

export const feedbackSchema = z.object({
  answerId: z.string().min(1).max(64),
  rating: z.enum(["up", "down"]),
  correction: z
    .string()
    .trim()
    .max(2000, "Keep the correction under 2000 characters")
    .nullish()
    .transform((v) => v || null),
});
