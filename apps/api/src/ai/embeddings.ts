/**
 * Turns text into vectors for search. Two implementations behind one interface:
 *
 * - LocalEmbedder: deterministic feature hashing of words and word pairs. No
 *   network, no key, no cost; good at matching shared vocabulary, blind to
 *   synonyms. The default, and what the tests use.
 * - OpenAICompatibleEmbedder: any /embeddings endpoint (OpenAI, a local
 *   server). Better meaning-level matches.
 *
 * Every stored vector records the model and version that produced it, and
 * search only compares vectors from the active one, so switching models is a
 * re-index, never a silent mix.
 */
import { z } from "zod";
import { EMBEDDING_DIMENSIONS } from "../db/schema.js";

export interface Embedder {
  readonly model: string;
  readonly version: number;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

export class EmbeddingError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

const STOP_WORDS = new Set("a an and are as at be by for from has have in is it its of on or that the this to was were will with".split(" "));

export function tokenize(text: string): string[] {
  return (text.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP_WORDS.has(w));
}

/** 32-bit FNV-1a: fast, stable across runs and machines. */
function fnv1a(text: string, seed = 0x811c9dc5): number {
  let h = seed;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class LocalEmbedder implements Embedder {
  readonly model = "local-hash";
  constructor(readonly version = 1, private readonly dimensions = EMBEDDING_DIMENSIONS) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vector(t));
  }

  private vector(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    const words = tokenize(text);
    // Words, a crude stem (first 5 letters) and neighbouring pairs, so "exports" still meets "export".
    const features = [...words, ...words.filter((w) => w.length > 5).map((w) => `${w.slice(0, 5)}~`), ...words.slice(1).map((w, i) => `${words[i]} ${w}`)];
    const counts = new Map<string, number>();
    for (const f of features) counts.set(f, (counts.get(f) ?? 0) + 1);
    for (const [feature, count] of counts) {
      const h = fnv1a(feature);
      const sign = fnv1a(feature, 0x9747b28c) & 1 ? 1 : -1;
      v[h % this.dimensions] += sign * (1 + Math.log(count));
    }
    // A fixed tiny component keeps empty text from becoming a zero vector (cosine undefined).
    v[0] += 1e-3;
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  }
}

const embeddingsResponse = z.object({
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
});

export class OpenAICompatibleEmbedder implements Embedder {
  constructor(
    private readonly opts: { baseUrl: string; apiKey: string; model: string; timeoutMs: number },
    readonly version = 1,
  ) {}
  get model() {
    return this.opts.model;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.opts.baseUrl.replace(/\/$/, "")}/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
        body: JSON.stringify({ model: this.opts.model, input: texts, dimensions: EMBEDDING_DIMENSIONS }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      throw new EmbeddingError(`embedding request failed: ${(err as Error).name}`, true);
    }
    if (!res.ok) throw new EmbeddingError(`embedding provider returned ${res.status}`, res.status === 429 || res.status >= 500);
    const parsed = embeddingsResponse.safeParse(await res.json().catch(() => null));
    if (!parsed.success || parsed.data.data.length !== texts.length) throw new EmbeddingError("embedding response had the wrong shape", false);
    const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (ordered.some((e) => e.length !== EMBEDDING_DIMENSIONS)) throw new EmbeddingError(`expected ${EMBEDDING_DIMENSIONS} dimensions`, false);
    return ordered;
  }
}

export function embedderFromConfig(config: {
  EMBEDDING_PROVIDER: "local" | "openai-compatible";
  EMBEDDING_BASE_URL: string;
  EMBEDDING_MODEL: string;
  EMBEDDING_API_KEY: string;
  EMBEDDING_VERSION: number;
  AI_TIMEOUT_MS: number;
}): Embedder {
  if (config.EMBEDDING_PROVIDER === "local") return new LocalEmbedder(config.EMBEDDING_VERSION);
  if (!config.EMBEDDING_API_KEY || !config.EMBEDDING_MODEL) throw new Error("EMBEDDING_API_KEY and EMBEDDING_MODEL are required for openai-compatible embeddings");
  return new OpenAICompatibleEmbedder(
    { baseUrl: config.EMBEDDING_BASE_URL, apiKey: config.EMBEDDING_API_KEY, model: config.EMBEDDING_MODEL, timeoutMs: config.AI_TIMEOUT_MS },
    config.EMBEDDING_VERSION,
  );
}
