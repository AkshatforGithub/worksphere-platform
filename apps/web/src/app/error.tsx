"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/ui/feedback";

/**
 * Catches unexpected rendering errors. Shows only a fixed message and the
 * error digest (a reference the server logs can be searched by), never
 * `error.message`, which could contain internal details.
 */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // Structured client-side log; real error reporting is wired in Assessment 14.
    console.error("[route-error]", { digest: error.digest });
  }, [error.digest]);

  return (
    <div className="p-4 md:p-6">
      <ErrorState reference={error.digest} onRetry={reset} />
    </div>
  );
}
