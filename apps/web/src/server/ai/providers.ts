/**
 * Model providers behind one small interface, so the assistant doesn't care
 * which model answers. `openai-compatible` talks to any OpenAI-style chat
 * endpoint (Grok by default); `fake` gives fixed, deterministic answers for
 * tests and offline demos.
 */
import "server-only";
import type { AiConfig } from "./config";
import type { ProjectContext } from "./context";

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type ChatRequest = {
  system: string;
  messages: ChatMessage[];
  context: ProjectContext;
  maxOutputTokens: number;
  signal: AbortSignal;
};

export interface ChatProvider {
  readonly name: string;
  readonly model: string;
  stream(request: ChatRequest): AsyncIterable<string>;
}

/** Raised for provider failures; `detail` is for logs only, never for users. */
export class ProviderError extends Error {
  constructor(
    public readonly kind: "unavailable" | "rejected" | "bad_response",
    public readonly detail: string,
  ) {
    super(`provider ${kind}: ${detail}`);
  }
}

export function createProvider(config: AiConfig): ChatProvider {
  if (config.provider === "fake") return new FakeProvider();
  if (config.provider === "openai-compatible") {
    if (!config.apiKey || !config.model) throw new ProviderError("unavailable", "AI_API_KEY or AI_MODEL is not set");
    return new OpenAICompatibleProvider(config.baseUrl, config.model, config.apiKey);
  }
  throw new ProviderError("unavailable", "assistant is turned off");
}

class OpenAICompatibleProvider implements ChatProvider {
  readonly name = "openai-compatible";
  constructor(
    private readonly baseUrl: string,
    readonly model: string,
    private readonly apiKey: string,
  ) {}

  async *stream({ system, messages, maxOutputTokens, signal }: ChatRequest): AsyncIterable<string> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: this.model,
          stream: true,
          temperature: 0.2,
          max_tokens: maxOutputTokens,
          messages: [{ role: "system", content: system }, ...messages],
        }),
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new ProviderError("unavailable", err instanceof Error ? err.message : String(err));
    }
    if (!res.ok || !res.body) {
      throw new ProviderError(res.status === 401 || res.status === 403 ? "rejected" : "unavailable", `HTTP ${res.status}`);
    }

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const data = line.trim();
        if (!data.startsWith("data:")) continue;
        const payload = data.slice(5).trim();
        if (payload === "[DONE]") return;
        try {
          const text = JSON.parse(payload)?.choices?.[0]?.delta?.content;
          if (typeof text === "string" && text) yield text;
        } catch {
          throw new ProviderError("bad_response", "unparseable stream chunk");
        }
      }
    }
  }
}

/**
 * Deterministic stand-in model. It reads the same project context the real
 * model gets and answers a few question types with citations. Clearly labelled
 * as a fixture in the UI.
 */
export class FakeProvider implements ChatProvider {
  readonly name = "fake";
  readonly model = "fake-fixture";
  constructor(private readonly delayMs = process.env.NODE_ENV === "test" ? 0 : 25) {}

  async *stream({ messages, context, signal }: ChatRequest): AsyncIterable<string> {
    const question = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const answer = fakeAnswer(question, context);
    for (const word of answer.split(/(?<= )/)) {
      if (signal.aborted) return;
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      yield word;
    }
  }
}

export function fakeAnswer(question: string, context: ProjectContext): string {
  const q = question.toLowerCase();
  const open = context.sources.filter((s) => s.status !== "done");
  const cite = (s: ProjectContext["sources"][number]) =>
    `- [${s.key}] ${s.title} (${s.assignee ?? "unassigned"}, due ${s.dueDate ?? "no date"})`;

  if (/overdue|late|behind/.test(q)) {
    const overdue = open.filter((s) => s.overdue);
    if (overdue.length === 0) return `Nothing in ${context.projectName} is overdue as of ${context.today}.`;
    return [`${overdue.length} task${overdue.length > 1 ? "s are" : " is"} overdue in ${context.projectName}:`, ...overdue.map(cite)].join("\n");
  }
  if (/who|workload|assign|busy|overload/.test(q)) {
    const byPerson = new Map<string, typeof open>();
    for (const s of open) byPerson.set(s.assignee ?? "unassigned", [...(byPerson.get(s.assignee ?? "unassigned") ?? []), s]);
    const rows = [...byPerson.entries()].sort((a, b) => b[1].length - a[1].length);
    return [
      `Open work by person in ${context.projectName}:`,
      ...rows.map(([name, list]) => `- ${name}: ${list.length} open (${list.map((s) => `[${s.key}]`).join(" ")})`),
    ].join("\n");
  }
  if (/block|risk|priority|urgent/.test(q)) {
    const risky = open.filter((s) => s.priority === "high" || s.overdue);
    if (risky.length === 0) return `No high-priority or overdue open tasks in ${context.projectName}.`;
    return [`The main risks are high-priority or overdue open tasks:`, ...risky.map(cite)].join("\n");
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
