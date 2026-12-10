/**
 * Model providers behind one interface. `openai-compatible` works with any
 * OpenAI-style chat endpoint (Grok by default); `fake` returns deterministic
 * answers for tests and offline demos.
 */
import type { Config } from "../config.js";
import type { ProjectContext } from "./context.js";

export type ChatMessage = { role: "user" | "assistant"; content: string };
/** A tool the model may ask to use, described as JSON Schema (OpenAI "function" format). */
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export type ChatRequest = {
  system: string;
  messages: ChatMessage[];
  context: ProjectContext;
  maxOutputTokens: number;
  signal: AbortSignal;
  /** Only allowlisted tools are ever offered. Empty or missing: none. */
  tools?: ToolSpec[];
};
export type ChatChunk =
  | { type: "text"; text: string }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  /** The model asks to use a tool. `arguments` is raw JSON text from the model: untrusted. */
  | { type: "tool_call"; name: string; arguments: string };

export interface ChatProvider {
  readonly name: string;
  readonly model: string;
  stream(request: ChatRequest): AsyncIterable<ChatChunk>;
}

/** `retryable` failures (network, 429, 5xx) may be retried; `detail` is for logs only. */
export class ProviderError extends Error {
  constructor(
    readonly kind: "unavailable" | "rate_limited" | "rejected" | "bad_response",
    readonly detail: string,
  ) {
    super(`provider ${kind}: ${detail}`);
  }
  get retryable(): boolean {
    return this.kind === "unavailable" || this.kind === "rate_limited";
  }
}

export function providerFromConfig(config: Config): ChatProvider {
  if (config.AI_PROVIDER === "fake") return new FakeProvider();
  if (config.AI_PROVIDER === "openai-compatible") {
    if (!config.AI_API_KEY || !config.AI_MODEL) throw new ProviderError("unavailable", "AI_API_KEY or AI_MODEL is not set");
    return new OpenAICompatibleProvider(config.AI_BASE_URL.replace(/\/+$/, ""), config.AI_MODEL, config.AI_API_KEY);
  }
  throw new ProviderError("unavailable", "assistant is turned off");
}

export class OpenAICompatibleProvider implements ChatProvider {
  readonly name = "openai-compatible";
  constructor(
    private readonly baseUrl: string,
    readonly model: string,
    private readonly apiKey: string,
  ) {}

  async *stream({ system, messages, maxOutputTokens, signal, tools }: ChatRequest): AsyncIterable<ChatChunk> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: this.model,
          stream: true,
          stream_options: { include_usage: true },
          temperature: 0.2,
          max_tokens: maxOutputTokens,
          messages: [{ role: "system", content: system }, ...messages],
          ...(tools?.length ? { tools: tools.map((t) => ({ type: "function", function: t })), tool_choice: "auto" } : {}),
        }),
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new ProviderError("unavailable", err instanceof Error ? err.message : String(err));
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      if (res.status === 429) throw new ProviderError("rate_limited", "HTTP 429");
      if (res.status >= 500) throw new ProviderError("unavailable", `HTTP ${res.status}`);
      throw new ProviderError("rejected", `HTTP ${res.status}`);
    }

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    // Tool calls arrive in pieces (name first, arguments in fragments), keyed by index.
    const calls = new Map<number, { name: string; arguments: string }>();
    const flushCalls = function* (): Generator<ChatChunk> {
      for (const c of calls.values()) if (c.name) yield { type: "tool_call", name: c.name, arguments: c.arguments };
      calls.clear();
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        yield* flushCalls();
        return;
      }
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const data = line.trim();
        if (!data.startsWith("data:")) continue;
        const payload = data.slice(5).trim();
        if (payload === "[DONE]") {
          yield* flushCalls();
          return;
        }
        let json: {
          choices?: { delta?: { content?: unknown; tool_calls?: { index?: number; function?: { name?: unknown; arguments?: unknown } }[] } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        try {
          json = JSON.parse(payload);
        } catch {
          throw new ProviderError("bad_response", "unparseable stream chunk");
        }
        const text = json.choices?.[0]?.delta?.content;
        if (typeof text === "string" && text) yield { type: "text", text };
        for (const part of json.choices?.[0]?.delta?.tool_calls ?? []) {
          const call = calls.get(part.index ?? 0) ?? { name: "", arguments: "" };
          if (typeof part.function?.name === "string") call.name += part.function.name;
          if (typeof part.function?.arguments === "string") call.arguments += part.function.arguments;
          if (call.arguments.length > 8000) throw new ProviderError("bad_response", "tool arguments too long");
          calls.set(part.index ?? 0, call);
        }
        if (json.usage) yield { type: "usage", inputTokens: json.usage.prompt_tokens ?? 0, outputTokens: json.usage.completion_tokens ?? 0 };
      }
    }
  }
}

export class FakeProvider implements ChatProvider {
  readonly name = "fake";
  readonly model = "fake-fixture";
  constructor(private readonly delayMs = process.env.NODE_ENV === "test" ? 0 : 25) {}

  async *stream({ messages, context, signal, tools }: ChatRequest): AsyncIterable<ChatChunk> {
    const question = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const comment = tools?.some((t) => t.name === "add_comment") ? fakeCommentProposal(question) : null;
    if (comment) {
      yield { type: "text", text: `I can post that comment on ${comment.taskKey}. Confirm it to post it under your name.` };
      yield { type: "tool_call", name: "add_comment", arguments: JSON.stringify(comment) };
      yield { type: "usage", inputTokens: Math.ceil(context.text.length / 4), outputTokens: 20 };
      return;
    }
    const proposal = tools?.some((t) => t.name === "create_task") ? fakeTaskProposal(question) : null;
    if (proposal) {
      yield { type: "text", text: `I can add "${proposal.title}" to ${context.projectName}. Check the details and confirm to create it.` };
      yield { type: "tool_call", name: "create_task", arguments: JSON.stringify(proposal) };
      yield { type: "usage", inputTokens: Math.ceil(context.text.length / 4), outputTokens: 30 };
      return;
    }
    const answer = fakeAnswer(question, context);
    for (const word of answer.split(/(?<= )/)) {
      if (signal.aborted) return;
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      yield { type: "text", text: word };
    }
    yield { type: "usage", inputTokens: Math.ceil(context.text.length / 4), outputTokens: Math.ceil(answer.length / 4) };
  }
}

/** 'Comment on WS-131: "Blocked on the vendor"' → { taskKey: "WS-131", body: "Blocked on the vendor" }. */
export function fakeCommentProposal(question: string): { taskKey: string; body: string } | null {
  const m = question.match(/\bcomment\s+(?:on|to)\s+([A-Za-z][A-Za-z0-9]{1,9}-\d{1,6})\s*(?::|saying|that)\s*["“]?([^"”\n]+?)["”]?\s*$/i);
  if (!m) return null;
  const body = m[2].trim();
  return body ? { taskKey: m[1].toUpperCase(), body: body.slice(0, 2000) } : null;
}

/**
 * "Create a task to update the SSO doc, high priority, due 2027-01-20"
 * → { title: "Update the SSO doc", priority: "high", dueDate: "2027-01-20" }.
 */
export function fakeTaskProposal(question: string): { title: string; priority?: string; dueDate?: string } | null {
  const m = question.match(/\b(?:create|add|make|open)\s+(?:a\s+|an\s+)?(?:new\s+)?task\b(?:\s+(?:to|for|called|named|:))?\s*["“]?([^"”,.\n]+)["”]?/i);
  if (!m) return null;
  const title = m[1].trim().replace(/^./, (c) => c.toUpperCase());
  if (title.length < 2) return null;
  const priority = question.match(/\b(low|medium|high)\s+priority\b/i)?.[1]?.toLowerCase();
  const dueDate = question.match(/\bdue\s+(\d{4}-\d{2}-\d{2})\b/i)?.[1];
  return { title: title.slice(0, 200), ...(priority ? { priority } : {}), ...(dueDate ? { dueDate } : {}) };
}

export function fakeAnswer(question: string, context: ProjectContext): string {
  const q = question.toLowerCase();
  const open = context.sources.filter((s) => s.status !== "done");
  const cite = (s: ProjectContext["sources"][number]) => `- [${s.key}] ${s.title} (${s.assignee ?? "unassigned"}, due ${s.dueDate ?? "no date"})`;

  if (/overdue|late|behind/.test(q)) {
    const overdue = open.filter((s) => s.overdue);
    if (overdue.length === 0) return `Nothing in ${context.projectName} is overdue as of ${context.today}.`;
    return [`${overdue.length} task${overdue.length > 1 ? "s are" : " is"} overdue in ${context.projectName}:`, ...overdue.map(cite)].join("\n");
  }
  if (/who|workload|assign|busy|overload/.test(q)) {
    const byPerson = new Map<string, typeof open>();
    for (const s of open) byPerson.set(s.assignee ?? "unassigned", [...(byPerson.get(s.assignee ?? "unassigned") ?? []), s]);
    const rows = [...byPerson.entries()].sort((a, b) => b[1].length - a[1].length);
    return [`Open work by person in ${context.projectName}:`, ...rows.map(([name, list]) => `- ${name}: ${list.length} open (${list.map((s) => `[${s.key}]`).join(" ")})`)].join("\n");
  }
  if (/block|risk|priority|urgent/.test(q)) {
    const risky = open.filter((s) => s.priority === "high" || s.overdue);
    if (risky.length === 0) return `No high-priority or overdue open tasks in ${context.projectName}.`;
    return ["The main risks are high-priority or overdue open tasks:", ...risky.map(cite)].join("\n");
  }
  // Specific questions ("how does the label rule work?") are answered from search notes.
  const best = context.notes[0];
  if (best && !/summar|status|progress|overview|how many/.test(q)) {
    const related = context.notes.filter((n) => n.ref !== best.ref).slice(0, 2);
    return [
      `From the notes on [${best.ref}]: ${best.text.replace(/\s+/g, " ").slice(0, 300)}`,
      ...(related.length ? ["Related:", ...related.map((n) => `- [${n.ref}] ${n.text.replace(/\s+/g, " ").slice(0, 120)}`)] : []),
    ].join("\n");
  }
  const counts = { todo: 0, in_progress: 0, review: 0, done: 0 };
  for (const s of context.sources) counts[s.status] += 1;
  const next = open.filter((s) => s.dueDate).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!)).slice(0, 3);
  return [
    `${context.projectName} has ${context.sources.length} tasks: ${counts.todo} to do, ${counts.in_progress} in progress, ${counts.review} in review and ${counts.done} done.`,
    next.length ? "Next due:" : "No open task has a due date.",
    ...next.map(cite),
  ].join("\n");
}
