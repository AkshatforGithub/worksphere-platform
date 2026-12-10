/**
 * Splits text into overlapping pieces small enough to embed and to quote back.
 * Breaks at paragraph, then sentence, then word boundaries, so a chunk rarely
 * cuts a sentence in half. The same input always gives the same chunks.
 */
export type ChunkOptions = { maxChars?: number; overlapChars?: number };

export function chunkText(text: string, { maxChars = 800, overlapChars = 120 }: ChunkOptions = {}): string[] {
  if (overlapChars >= maxChars) throw new Error("overlapChars must be smaller than maxChars");
  const clean = text.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  // Pieces no longer than maxChars, each ending at the most natural break available.
  const pieces: string[] = [];
  for (const paragraph of clean.split(/\n\n/)) {
    if (paragraph.length <= maxChars) {
      pieces.push(paragraph);
      continue;
    }
    for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
      if (sentence.length <= maxChars) pieces.push(sentence);
      else pieces.push(...hardSplit(sentence, maxChars));
    }
  }

  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const joined = current ? `${current} ${piece}` : piece;
    if (joined.length <= maxChars) {
      current = joined;
      continue;
    }
    chunks.push(current);
    const tail = overlapTail(current, overlapChars);
    current = tail && tail.length + 1 + piece.length <= maxChars ? `${tail} ${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}

function hardSplit(text: string, maxChars: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    const cut = rest.lastIndexOf(" ", maxChars);
    const at = cut > maxChars / 2 ? cut : maxChars;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** The last few words of a chunk, repeated at the start of the next for context. */
function overlapTail(text: string, overlapChars: number): string {
  if (overlapChars <= 0) return "";
  const start = text.length - overlapChars;
  const space = text.indexOf(" ", start);
  return space === -1 ? "" : text.slice(space + 1);
}
