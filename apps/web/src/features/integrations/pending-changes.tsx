"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card } from "@/components/ui/feedback";
import type { ActionResult } from "@/lib/action-result";
import type { PendingAction } from "./types";

type Decision = "confirm" | "reject" | "undo";
type Props = {
  projectId: string;
  initial: PendingAction[];
  decideAction: (input: { actionId: string; decision: Decision }) => Promise<ActionResult<{ status: string; summary: string; result: { key?: string } | null }>>;
  listAction: (input: { projectId: string }) => Promise<ActionResult<PendingAction[]>>;
};

const time = (iso: string) => new Date(iso).toISOString().slice(11, 16);

/**
 * Changes the assistant proposed for you, in the app or from a connected AI
 * client (MCP). Nothing has happened until you confirm; a confirmed change can
 * be undone for a while, unless someone has built on it since.
 */
export function PendingChanges({ projectId, initial, decideAction, listAction }: Props) {
  const [items, setItems] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const refresh = () =>
    start(async () => {
      const res = await listAction({ projectId });
      if (res.ok) setItems(res.data);
    });

  const decide = (item: PendingAction, decision: Decision) =>
    start(async () => {
      setError(null);
      setNotice(null);
      const res = await decideAction({ actionId: item.id, decision });
      if (!res.ok) {
        setError(res.message);
      } else {
        const key = res.data.result?.key;
        setNotice(decision === "confirm" ? `Done${key ? `: ${key}` : ""}. Reload the board to see it.` : decision === "undo" ? "Undone." : "Dismissed.");
      }
      const list = await listAction({ projectId });
      if (list.ok) setItems(list.data);
    });

  if (items.length === 0 && !notice && !error) return null;
  return (
    <Card className="mb-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold text-strong">pending changes</h2>
        <Badge tone={items.some((i) => i.status === "proposed") ? "accent" : "neutral"}>{items.filter((i) => i.status === "proposed").length} waiting</Badge>
        <Button variant="ghost" className="ml-auto" disabled={pending} onClick={refresh}>
          refresh
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted">Proposed by the assistant or a connected AI client. Nothing changes until you confirm.</p>
      <ul aria-label="Pending changes" className="mt-2 divide-y divide-line">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            <Badge tone={item.source === "mcp" ? "warn" : "neutral"}>{item.source === "mcp" ? "ai client" : "assistant"}</Badge>
            <span className="min-w-0 flex-1 text-strong">{item.summary}</span>
            {item.status === "proposed" ? (
              <>
                <span className="text-xs text-muted">expires {time(item.expiresAt)} UTC</span>
                <Button variant="primary" disabled={pending} aria-label={`confirm: ${item.summary}`} onClick={() => decide(item, "confirm")}>
                  confirm
                </Button>
                <Button variant="ghost" disabled={pending} aria-label={`dismiss: ${item.summary}`} onClick={() => decide(item, "reject")}>
                  dismiss
                </Button>
              </>
            ) : item.status === "confirmed" && item.undoUntil ? (
              <>
                <Badge tone="ok">done{item.result?.key ? ` · ${item.result.key}` : ""}</Badge>
                <Button variant="ghost" disabled={pending} aria-label={`undo: ${item.summary}`} onClick={() => decide(item, "undo")}>
                  undo
                </Button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      <div aria-live="polite" className="text-sm">
        {error ? (
          <p role="alert" className="mt-2 text-danger">
            {error}
          </p>
        ) : null}
        {notice ? <p className="mt-2 text-ok">{notice}</p> : null}
      </div>
    </Card>
  );
}
