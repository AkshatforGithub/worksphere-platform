"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { assistantDecisionAction, assistantFeedbackAction } from "@/server/actions";
import { AssistantPanel } from "./assistant-panel";

type Props = { projectId: string; projectName: string; userId: string; modelLabel: string };

/**
 * Opens the assistant beside the board. Non-modal, so the board stays usable;
 * Escape closes it and focus returns to the button that opened it.
 */
export function AssistantDrawer({ projectId, projectName, userId, modelLabel }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector("textarea")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        openerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <Button ref={openerRef} variant="primary" aria-expanded={open} aria-controls="assistant-panel" onClick={() => setOpen((v) => !v)}>
        {open ? "close assistant" : "ask assistant"}
      </Button>
      <aside
        id="assistant-panel"
        ref={panelRef}
        aria-label="Project assistant"
        hidden={!open}
        className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-line bg-surface shadow-card sm:w-[420px]"
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="font-semibold text-strong">
            <span className="text-accent" aria-hidden="true">
              &gt;_{" "}
            </span>
            assistant
          </h2>
          <span className="truncate text-xs text-muted">{projectName}</span>
          <Button
            variant="ghost"
            className="ml-auto"
            onClick={() => {
              setOpen(false);
              openerRef.current?.focus();
            }}
          >
            close
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          <AssistantPanel
            projectId={projectId}
            projectName={projectName}
            storageKey={`ws-assistant:${userId}:${projectId}`}
            modelLabel={modelLabel}
            feedbackAction={assistantFeedbackAction}
            decisionAction={assistantDecisionAction}
            // A confirmed task should appear on the board straight away.
            onChanged={() => router.refresh()}
          />
        </div>
      </aside>
    </>
  );
}
