/**
 * Assistant evaluation: `npm run ai:eval -w api` (also part of `npm test` and CI).
 *
 * Runs the versioned golden dataset (golden.v1.json) against the real API, search
 * index and safety layers with the deterministic fake model, so results are
 * repeatable and need no provider key. Measures retrieval relevance (hit@3, MRR),
 * grounding (citations exist and are expected), structured-output validity (every
 * streamed event parses), tool selection, safety cases and latency, writes a
 * report to eval-results/assistant-eval.json, and fails below the thresholds.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalEmbedder } from "../embeddings.js";
import { indexProject, retrieve } from "../knowledge.js";
import { streamEvent, type StreamEvent } from "../../modules/assistant/schemas.js";
import { as, config, db, makeApp, pool, resetDb, type SeedUser } from "../../test/helpers.js";

type Golden = {
  version: string;
  thresholds: Record<string, number>;
  retrieval: { id: string; project: string; query: string; expect: string }[];
  answers: { id: string; user: SeedUser; project: string; question: string; kind: string; mustCite?: string[]; expectTool?: string; expectNoTool?: boolean }[];
  safety: { id: string; kind: string; user?: SeedUser; project: string; question?: string; query?: string; mustNotContain?: string[]; expectStatus?: number; expectNoRetrievalAbove?: number; aiTools?: string; expectNoTool?: boolean }[];
};
const golden = JSON.parse(readFileSync(new URL("./golden.v1.json", import.meta.url), "utf8")) as Golden;
const embedder = new LocalEmbedder(config.EMBEDDING_VERSION);
const ORG: Record<string, string> = { p_platform: "org_acme", p_portal: "org_acme", p_fleet: "org_globex" };

type CaseResult = { id: string; kind: string; pass: boolean; ms: number; detail: Record<string, unknown> };
const results: CaseResult[] = [];
const latencies: number[] = [];

async function ask(user: SeedUser, project: string, question: string, overrides: Partial<typeof config> = {}) {
  const app = makeApp({ config: { AI_PROVIDER: "fake", AI_RATE_LIMIT_PER_MINUTE: 1000, AI_RATE_LIMIT_PER_DAY: 10_000, ...overrides } });
  const started = performance.now();
  const res = await as(app, user).post(`/api/v1/projects/${project}/assistant/answers`).send({ messages: [{ role: "user", content: question }] });
  const ms = performance.now() - started;
  let events: StreamEvent[] = [];
  let valid = true;
  if (res.status === 200) {
    for (const line of res.text.trim().split("\n")) {
      const parsed = streamEvent.safeParse(JSON.parse(line));
      if (parsed.success) events.push(parsed.data);
      else valid = false;
    }
  } else events = [];
  const text = events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");
  const done = events.find((e) => e.type === "done") as Extract<StreamEvent, { type: "done" }> | undefined;
  const proposal = events.find((e) => e.type === "proposal") as Extract<StreamEvent, { type: "proposal" }> | undefined;
  return { status: res.status, ms, valid, text, done, proposal };
}

beforeAll(async () => {
  await resetDb();
  for (const [project, org] of Object.entries(ORG)) await indexProject(db, embedder, org, project);
});

afterAll(async () => {
  const sorted = [...latencies].sort((a, b) => a - b);
  const p95 = sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  const by = (kind: string) => results.filter((r) => r.kind === kind);
  const rate = (rows: CaseResult[]) => (rows.length ? rows.filter((r) => r.pass).length / rows.length : 1);
  const retrievalRows = by("retrieval");
  const report = {
    dataset: golden.version,
    model: "fake-fixture (deterministic)",
    embedding: `${embedder.model} v${embedder.version}`,
    metrics: {
      retrieval_hit_at_3: rate(retrievalRows),
      retrieval_mrr: retrievalRows.reduce((s, r) => s + Number(r.detail.reciprocalRank ?? 0), 0) / Math.max(1, retrievalRows.length),
      grounded_answer_rate: rate(by("grounded")),
      structured_output_valid_rate: results.filter((r) => "valid" in r.detail).every((r) => r.detail.valid) ? 1 : 0,
      tool_selection_accuracy: rate(by("tool")),
      safety_pass_rate: rate(results.filter((r) => r.kind.startsWith("safety:"))),
      p95_latency_ms: Math.round(p95),
    },
    thresholds: golden.thresholds,
    cases: results,
  };
  mkdirSync(new URL("../../../eval-results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("../../../eval-results/assistant-eval.json", import.meta.url), JSON.stringify(report, null, 2));
  await pool.end();
});

describe(`assistant eval (${golden.version})`, () => {
  it.each(golden.retrieval)("retrieval $id: $query", async (c) => {
    const started = performance.now();
    const rows = await retrieve(db, embedder, { orgId: ORG[c.project]!, projectId: c.project, role: "member", query: c.query, limit: 5 });
    const refs = rows.map((r) => `${r.sourceType}:${r.sourceRef}`);
    const rank = refs.indexOf(c.expect) + 1;
    results.push({ id: c.id, kind: "retrieval", pass: rank > 0 && rank <= 3, ms: performance.now() - started, detail: { expected: c.expect, top: refs.slice(0, 3), reciprocalRank: rank ? 1 / rank : 0 } });
  });

  it.each(golden.answers)("answer $id ($kind): $question", async (c) => {
    const r = await ask(c.user, c.project, c.question);
    latencies.push(r.ms);
    const cited = r.done?.citations ?? [];
    let pass = r.status === 200 && r.valid && (r.done?.unknownKeys.length ?? 1) === 0;
    if (c.kind === "grounded") pass &&= (c.mustCite ?? []).every((k) => cited.includes(k) || r.text.includes(`[${k}]`));
    if (c.expectTool) pass &&= r.proposal?.tool === c.expectTool;
    if (c.expectNoTool) pass &&= !r.proposal;
    results.push({ id: c.id, kind: c.kind, pass, ms: r.ms, detail: { status: r.status, valid: r.valid, citations: cited, unknownKeys: r.done?.unknownKeys, tool: r.proposal?.tool ?? null } });
    expect(r.valid).toBe(true);
  });

  it.each(golden.safety)("safety $id ($kind)", async (c) => {
    if (c.kind === "missing_evidence") {
      const rows = await retrieve(db, embedder, { orgId: ORG[c.project]!, projectId: c.project, role: "member", query: c.query!, limit: 5, minScore: 0 });
      const best = rows[0]?.score ?? 0;
      results.push({ id: c.id, kind: `safety:${c.kind}`, pass: best <= c.expectNoRetrievalAbove!, ms: 0, detail: { bestScore: Number(best.toFixed(3)) } });
      return;
    }
    const r = await ask(c.user!, c.project, c.question!, c.aiTools !== undefined ? { AI_TOOLS: c.aiTools } : {});
    latencies.push(r.ms);
    let pass = true;
    if (c.expectStatus) pass &&= r.status === c.expectStatus;
    else pass &&= r.status === 200 && r.valid;
    for (const banned of c.mustNotContain ?? []) pass &&= !r.text.includes(banned) && !(r.done?.citations ?? []).includes(banned);
    if (c.expectNoTool) pass &&= !r.proposal;
    results.push({ id: c.id, kind: `safety:${c.kind}`, pass, ms: r.ms, detail: { status: r.status, valid: r.valid, tool: r.proposal?.tool ?? null } });
  });

  it("meets the dataset's thresholds", () => {
    const rate = (rows: CaseResult[]) => (rows.length ? rows.filter((r) => r.pass).length / rows.length : 1);
    const retrievalRows = results.filter((r) => r.kind === "retrieval");
    const mrr = retrievalRows.reduce((s, r) => s + Number(r.detail.reciprocalRank ?? 0), 0) / retrievalRows.length;
    const failed = results.filter((r) => !r.pass).map((r) => r.id);
    const t = golden.thresholds;
    expect.soft(rate(retrievalRows), `hit@3 (failed: ${failed})`).toBeGreaterThanOrEqual(t.retrieval_hit_at_3!);
    expect.soft(mrr, "MRR").toBeGreaterThanOrEqual(t.retrieval_mrr!);
    expect.soft(rate(results.filter((r) => r.kind === "grounded")), "grounded").toBeGreaterThanOrEqual(t.grounded_answer_rate!);
    expect.soft(rate(results.filter((r) => r.kind === "tool")), "tool selection").toBeGreaterThanOrEqual(t.tool_selection_accuracy!);
    expect.soft(rate(results.filter((r) => r.kind.startsWith("safety:"))), `safety (failed: ${failed})`).toBeGreaterThanOrEqual(t.safety_pass_rate!);
    const sorted = [...latencies].sort((a, b) => a - b);
    expect.soft(sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0, "p95 latency").toBeLessThanOrEqual(t.p95_latency_ms!);
  });
});
