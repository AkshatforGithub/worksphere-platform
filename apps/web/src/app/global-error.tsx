"use client";

/** Last-resort boundary when the root layout itself fails. Plain styles: the theme may not have loaded. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ background: "#0a0a0a", color: "#fafaf0", fontFamily: "monospace", padding: 32 }}>
        <h1>error: WorkSphere couldn&apos;t load</h1>
        <p>Please try again in a moment.</p>
        {error.digest ? <p style={{ color: "#8a8a7e" }}>ref: {error.digest}</p> : null}
        <button type="button" onClick={reset} style={{ marginTop: 16, padding: "6px 12px" }}>
          retry
        </button>
      </body>
    </html>
  );
}
