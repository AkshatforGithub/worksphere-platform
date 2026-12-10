"use client";
/**
 * A small in-page bus for live hints. One connection (LiveConnection) feeds it;
 * any component can listen (the notification bell, the triage panel). Hints only
 * say "something changed"; components re-load through server actions, so the
 * API's permission checks still decide what anyone sees.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";

export type Hint = {
  type: string;
  eventId?: string;
  projectId?: string | null;
  taskId?: string | null;
  actorId?: string;
  runId?: string;
  status?: string;
  unread?: number;
};

export type LiveStatus = "connecting" | "live" | "reconnecting" | "off";

const listeners = new Set<(hint: Hint) => void>();
const statusListeners = new Set<() => void>();
let status: LiveStatus = "off";

export const liveBus = {
  emit(hint: Hint) {
    for (const l of listeners) l(hint);
  },
  on(listener: (hint: Hint) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setStatus(next: LiveStatus) {
    if (next === status) return;
    status = next;
    for (const l of statusListeners) l();
  },
  getStatus: () => status,
  subscribeStatus(listener: () => void): () => void {
    statusListeners.add(listener);
    return () => statusListeners.delete(listener);
  },
};

export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(liveBus.subscribeStatus, liveBus.getStatus, () => "off");
}

/** Calls `onHint` for every hint while the component is mounted (always the latest callback). */
export function useHints(onHint: (hint: Hint) => void): void {
  const ref = useRef(onHint);
  useEffect(() => {
    ref.current = onHint;
  });
  useEffect(() => liveBus.on((h) => ref.current(h)), []);
}

export type SseFrame = { event: string; data: unknown };

/** Splits buffered SSE text into complete frames; returns the unfinished tail to keep. */
export function parseSse(buffer: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = [];
  const blocks = buffer.replace(/\r\n/g, "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  for (const block of blocks) {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue; // comment / heartbeat
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) continue;
    try {
      frames.push({ event, data: JSON.parse(data.join("\n")) });
    } catch {
      // Not JSON: not from us, ignore.
    }
  }
  return { frames, rest };
}

/** Hints that mean data on the current page may be stale. */
export const isDataChange = (h: Hint) => /^(task|comment|project|milestone)\./.test(h.type);
