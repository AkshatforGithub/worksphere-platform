import { describe, expect, it } from "vitest";
import { chunkText } from "./chunking.js";
import { LocalEmbedder, tokenize } from "./embeddings.js";

describe("chunkText", () => {
  it("keeps short text as one chunk and drops empty text", () => {
    expect(chunkText("  Fix the  login\r\nbug.  ")).toEqual(["Fix the login\nbug."]);
    expect(chunkText(" \n ")).toEqual([]);
  });

  it("splits long text at sentence boundaries within the size limit, with overlap", () => {
    const sentence = (i: number) => `Sentence number ${i} talks about the export job and its memory use.`;
    const text = Array.from({ length: 40 }, (_, i) => sentence(i)).join(" ");
    const chunks = chunkText(text, { maxChars: 300, overlapChars: 60 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(300);
    // Every sentence survives somewhere, and consecutive chunks share some words.
    for (let i = 0; i < 40; i++) expect(chunks.some((c) => c.includes(`number ${i} `))).toBe(true);
    expect(chunks[1].startsWith(chunks[0].slice(-20).split(" ").slice(-1)[0]) || chunks[1].includes(chunks[0].slice(-15))).toBe(true);
  });

  it("hard-splits a single enormous word run without losing text", () => {
    const text = "x".repeat(2500);
    const chunks = chunkText(text, { maxChars: 800, overlapChars: 0 });
    expect(chunks.join("")).toBe(text);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(800);
  });

  it("is deterministic and rejects overlap larger than the chunk", () => {
    const text = "One. Two. Three. ".repeat(200);
    expect(chunkText(text)).toEqual(chunkText(text));
    expect(() => chunkText(text, { maxChars: 100, overlapChars: 100 })).toThrow();
  });
});

describe("LocalEmbedder", () => {
  const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

  it("produces stable unit vectors of the stored dimension", async () => {
    const e = new LocalEmbedder();
    const [a, b] = await e.embed(["Audit log export to CSV", "Audit log export to CSV"]);
    expect(a).toHaveLength(1536);
    expect(a).toEqual(b);
    expect(cosine(a, a)).toBeCloseTo(1, 6);
    const [empty] = await e.embed([""]);
    expect(Number.isFinite(cosine(empty, empty))).toBe(true);
  });

  it("scores shared vocabulary above unrelated text", async () => {
    const [q, near, far] = await new LocalEmbedder().embed(["how do csv exports stream", "Large exports must stream instead of loading everything", "Wireframe account settings page"]);
    expect(cosine(q, near)).toBeGreaterThan(cosine(q, far) + 0.1);
  });

  it("ignores case, accents and stop words", () => {
    expect(tokenize("The Café IS open")).toEqual(["cafe", "open"]);
  });
});
