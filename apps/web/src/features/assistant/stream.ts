/** Client side of the assistant's NDJSON stream. */
import type { AssistantNote, AssistantSource } from "./types";

export type StreamEvent =
  | { type: "meta"; answerId: string; sources: AssistantSource[]; notes?: AssistantNote[]; model: string; provider: string; promptVersion: string }
  | { type: "delta"; text: string }
  | { type: "proposal"; actionId: string; tool: string; summary: string; args: Record<string, unknown>; expiresAt: string }
  | { type: "done"; citations?: string[]; unknownKeys?: string[]; redacted?: string[]; blockedActions?: number }
  | { type: "error"; code?: string; message: string };

export const NETWORK_MESSAGE = "We couldn't reach the assistant. Check your connection and try again.";

/** Throws an Error whose message is safe to show; yields events otherwise. */
export async function* askAssistant(
  body: { projectId: string; messages: { role: "user" | "assistant"; content: string }[] },
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): AsyncGenerator<StreamEvent> {
  let res: Response;
  try {
    res = await fetchImpl("/api/assistant", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) return;
    throw new Error(NETWORK_MESSAGE, { cause: err });
  }
  if (!res.ok || !res.body) {
    let message = NETWORK_MESSAGE;
    try {
      const data = await res.json();
      const fields = data?.error?.details ?? data?.error?.fieldErrors;
      const fieldMessage = fields ? Object.values(fields)[0] : null;
      message = (typeof fieldMessage === "string" && fieldMessage) || data?.error?.message || message;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as StreamEvent;
    }
  } catch (err) {
    if (signal.aborted) return;
    throw new Error(NETWORK_MESSAGE, { cause: err });
  }
}

/** Splits answer text into plain parts and [KEY-123] citations. */
export function splitCitations(text: string): ({ kind: "text"; value: string } | { kind: "cite"; key: string })[] {
  const parts: ({ kind: "text"; value: string } | { kind: "cite"; key: string })[] = [];
  const re = /\[([A-Z][A-Z0-9]{0,5}-\d+)\]/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) parts.push({ kind: "text", value: text.slice(last, m.index) });
    parts.push({ kind: "cite", key: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", value: text.slice(last) });
  return parts;
}
