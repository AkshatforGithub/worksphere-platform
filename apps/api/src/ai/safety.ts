/**
 * Data minimization for the assistant, applied in both directions.
 *
 * - Going in: emails, secrets and card-like numbers are removed from the
 *   question, the history and the project records before a provider sees them.
 * - Coming out: links, images, emails and secrets are removed from the answer
 *   as it streams, so a manipulated answer can't carry data to an outside
 *   address or show a tracking image. Answers only need task keys.
 *
 * Pattern-based: it catches the common shapes, not every possible secret.
 */
export type RedactionKind = "link" | "email" | "secret" | "number";

const RULES: { kind: RedactionKind; pattern: RegExp; replace: string | ((...m: string[]) => string) }[] = [
  // Markdown images and links first, so the whole construct goes.
  { kind: "link", pattern: /!\[[^\]\n]*\]\([^)\n]*\)/g, replace: "[image removed]" },
  { kind: "link", pattern: /\[([^\]\n]+)\]\((?!#)[^)\n]*\)/g, replace: (_m, text) => `${text} [link removed]` },
  { kind: "link", pattern: /\b(?:https?|ftp|javascript|data|file):[^\s<>"'`]+/gi, replace: "[link removed]" },
  { kind: "link", pattern: /\bwww\.[^\s<>"'`]+/gi, replace: "[link removed]" },
  { kind: "email", pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, replace: "[email removed]" },
  { kind: "secret", pattern: /\b(?:sk|pk|rk|xai)-[A-Za-z0-9_-]{16,}/g, replace: "[secret removed]" },
  { kind: "secret", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replace: "[secret removed]" },
  { kind: "secret", pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: "[secret removed]" },
  { kind: "secret", pattern: /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, replace: "[secret removed]" },
  { kind: "secret", pattern: /\b(password|passwd|secret|api[_-]?key|token)(\s*[:=]\s*)\S+/gi, replace: (_m, label, sep) => `${label}${sep}[secret removed]` },
  { kind: "secret", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g, replace: "Bearer [secret removed]" },
  { kind: "secret", pattern: /\b[A-Za-z0-9+/_-]{40,}={0,2}/g, replace: "[secret removed]" },
  { kind: "number", pattern: /\b(?:\d[ -]?){12,18}\d\b/g, replace: "[number removed]" },
];

export function redactText(text: string): { text: string; kinds: RedactionKind[] } {
  const kinds = new Set<RedactionKind>();
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (...m) => {
      kinds.add(rule.kind);
      return typeof rule.replace === "string" ? rule.replace : rule.replace(...(m as string[]));
    });
  }
  return { text: out, kinds: [...kinds] };
}

/**
 * Redacts a stream of text. It holds back the last two words, since a link or
 * a "token: value" pair may still be arriving, and releases everything before.
 */
export class StreamRedactor {
  private pending = "";
  readonly kinds = new Set<RedactionKind>();

  push(chunk: string): string {
    this.pending += chunk;
    const cut = this.safeCut();
    if (cut <= 0) return "";
    const ready = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    return this.clean(ready);
  }

  end(): string {
    const rest = this.clean(this.pending);
    this.pending = "";
    return rest;
  }

  private safeCut(): number {
    // Position after the whitespace that precedes the second-to-last word.
    const boundaries = [...this.pending.matchAll(/\s+/g)].map((m) => m.index! + m[0].length);
    if (boundaries.length < 2) return this.pending.length > 4000 ? this.pending.length : 0;
    return boundaries[boundaries.length - 2];
  }

  private clean(text: string): string {
    const r = redactText(text);
    r.kinds.forEach((k) => this.kinds.add(k));
    return r.text;
  }
}
