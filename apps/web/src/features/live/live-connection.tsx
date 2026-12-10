"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { isDataChange, liveBus, parseSse, useLiveStatus, type Hint } from "./bus";

const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;
const REFRESH_DEBOUNCE_MS = 400;

const LABEL = { live: "live", connecting: "connecting", reconnecting: "reconnecting", off: "offline" } as const;
const HELP = {
  live: "Changes by others appear without reloading.",
  connecting: "Connecting to live updates.",
  reconnecting: "Live updates paused; reconnecting. Reload to see the latest.",
  off: "Live updates are off. Reload to see changes by others.",
} as const;

/**
 * Keeps one live-update stream open for the page. On a data hint it refreshes
 * the server components (debounced, so a burst of edits is one refresh); every
 * hint also goes to the bus for the bell and the triage panel.
 *
 * Reconnects when the stream ends (token expiry, server restart) with backoff;
 * stops for good when the server says it's switched off or the session is gone.
 */
export function LiveConnection() {
  const router = useRouter();
  const status = useLiveStatus();

  useEffect(() => {
    let stopped = false;
    let ctrl: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY_MS;
    let connectedBefore = false;

    const refresh = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => router.refresh(), REFRESH_DEBOUNCE_MS);
    };
    const retry = (ms = delay) => {
      if (stopped) return;
      liveBus.setStatus("reconnecting");
      retryTimer = setTimeout(connect, ms);
      delay = Math.min(delay * 2, MAX_RETRY_MS);
    };
    const handle = (event: string, data: unknown) => {
      if (event === "ready") liveBus.emit({ type: "notification", unread: (data as { unread?: number }).unread });
      if (event !== "change") return;
      const hint = data as Hint;
      liveBus.emit(hint);
      if (isDataChange(hint)) refresh();
    };

    async function connect() {
      if (stopped) return;
      ctrl = new AbortController();
      let res: Response;
      try {
        res = await fetch("/api/events", { signal: ctrl.signal, cache: "no-store", headers: { accept: "text/event-stream" } });
      } catch {
        return retry();
      }
      if ([401, 403, 503].includes(res.status)) return liveBus.setStatus("off");
      if (!res.ok || !res.body) return retry(res.status === 429 ? MAX_RETRY_MS : delay);

      liveBus.setStatus("live");
      delay = FIRST_RETRY_MS;
      // Anything missed while disconnected: catch up once.
      if (connectedBefore) refresh();
      connectedBefore = true;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const { frames, rest } = parseSse(buffer + value);
          buffer = rest;
          for (const f of frames) handle(f.event, f.data);
        }
      } catch {
        // aborted or dropped
      }
      // The server ends streams on purpose (token expiry, restart): come back quickly.
      if (!stopped) retry(500);
    }

    liveBus.setStatus("connecting");
    void connect();
    return () => {
      stopped = true;
      ctrl?.abort();
      clearTimeout(retryTimer);
      clearTimeout(refreshTimer);
      liveBus.setStatus("off");
    };
  }, [router]);

  return (
    <span role="status" title={HELP[status]} className="flex items-center gap-1.5 font-mono text-xs text-muted">
      <span aria-hidden="true" className={status === "live" ? "text-ok" : status === "off" ? "text-muted" : "text-warn"}>
        ●
      </span>
      {LABEL[status]}
      <span className="sr-only">. {HELP[status]}</span>
    </span>
  );
}
