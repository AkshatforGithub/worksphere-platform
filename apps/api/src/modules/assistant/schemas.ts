import { z } from "zod";

export const QUESTION_MAX = 1000;
export const HISTORY_MAX = 12;

export const askBody = z
  .object({
    messages: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.string().trim().min(1, "Message is empty").max(4000, "Message is too long"),
          })
          .strict(),
      )
      .min(1, "Ask a question")
      .max(HISTORY_MAX, `At most ${HISTORY_MAX} messages of history`),
  })
  .strict()
  .refine((b) => b.messages.at(-1)?.role === "user", { message: "The last message must be a question", path: ["messages"] })
  .refine((b) => (b.messages.at(-1)?.content.length ?? 0) <= QUESTION_MAX, { message: `Questions can be at most ${QUESTION_MAX} characters`, path: ["messages"] });
export type AskBody = z.infer<typeof askBody>;

export const feedbackBody = z
  .object({
    rating: z.enum(["up", "down"]),
    correction: z.string().trim().max(2000, "Keep the correction under 2000 characters").nullish().transform((v) => v || null),
  })
  .strict();

/** Every event the stream can send; checked before it leaves the server. */
export const streamEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("meta"),
    answerId: z.string(),
    requestId: z.string(),
    model: z.string(),
    provider: z.string(),
    promptVersion: z.string(),
    sources: z.array(
      z.object({
        key: z.string(),
        title: z.string(),
        status: z.enum(["todo", "in_progress", "review", "done"]),
        priority: z.enum(["low", "medium", "high"]),
        assignee: z.string().nullable(),
        dueDate: z.string().nullable(),
        overdue: z.boolean(),
      }),
    ),
    // Which passages search added to the context (the text itself stays server-side).
    notes: z.array(z.object({ ref: z.string(), sourceType: z.enum(["project", "task", "comment"]), score: z.number() })),
  }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  // A proposed change waiting for the user's decision; nothing has happened yet.
  z.object({
    type: z.literal("proposal"),
    actionId: z.string(),
    tool: z.string(),
    summary: z.string(),
    args: z.record(z.string(), z.unknown()),
    expiresAt: z.string(),
  }),
  z.object({
    type: z.literal("done"),
    citations: z.array(z.string()),
    unknownKeys: z.array(z.string()),
    // What output filtering removed, and how many model tool calls were refused.
    redacted: z.array(z.enum(["link", "email", "secret", "number"])),
    blockedActions: z.number().int().min(0),
  }),
  z.object({ type: z.literal("error"), code: z.enum(["UNAVAILABLE", "TIMEOUT", "BAD_OUTPUT"]), message: z.string() }),
]);
export type StreamEvent = z.infer<typeof streamEvent>;
