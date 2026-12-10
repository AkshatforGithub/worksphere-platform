"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import type { ActionResult } from "@/lib/action-result";
import { useHints } from "@/features/live/bus";
import type { NotificationItem } from "./types";

type Props = {
  initialUnread: number;
  listAction: () => Promise<ActionResult<{ items: NotificationItem[]; unread: number }>>;
  markReadAction: (input: { ids: string[] } | { all: true }) => Promise<ActionResult<{ marked: number; unread: number }>>;
};

const when = (iso: string) => {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 1440) return `${Math.round(mins / 60)}h ago`;
  return new Date(iso).toISOString().slice(0, 10);
};

/**
 * Bell with the unread count. The count updates live (hints carry the new
 * number); the list itself is loaded through a server action when opened, so
 * it always comes from the API with the caller's own permissions.
 */
export function NotificationBell({ initialUnread, listAction, markReadAction }: Props) {
  const [unread, setUnread] = useState(initialUnread);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const load = useCallback(
    () =>
      start(async () => {
        const res = await listAction();
        if (res.ok) {
          setItems(res.data.items);
          setUnread(res.data.unread);
          setError(null);
        } else setError(res.message);
      }),
    [listAction],
  );

  useHints((h) => {
    if (h.type !== "notification") return;
    if (typeof h.unread === "number") setUnread(h.unread);
    if (open && h.eventId) load(); // a new one arrived while the list is open
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) load();
  };

  const mark = (input: { ids: string[] } | { all: true }) =>
    start(async () => {
      const res = await markReadAction(input);
      if (!res.ok) return setError(res.message);
      setUnread(res.data.unread);
      const ids = "ids" in input ? new Set(input.ids) : null;
      const now = new Date().toISOString();
      setItems((list) => list?.map((n) => (!ids || ids.has(n.id) ? { ...n, readAt: n.readAt ?? now } : n)) ?? null);
    });

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        className="relative flex items-center gap-1 rounded-ws border border-line px-2 py-1 font-mono text-xs text-strong hover:bg-surface-2"
      >
        <span aria-hidden="true">◔</span> inbox
        {unread ? (
          <span aria-hidden="true" className="ml-1 bg-accent px-1.5 text-[11px] font-bold text-accent-contrast">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          id={panelId}
          role="region"
          aria-label="Notifications"
          className="absolute right-0 z-40 mt-2 w-[min(24rem,90vw)] border border-line bg-surface shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <p className="font-semibold text-strong">notifications</p>
            <button
              type="button"
              onClick={() => mark({ all: true })}
              disabled={!unread || pending}
              className="font-mono text-xs text-accent hover:underline disabled:text-muted disabled:no-underline"
            >
              mark all read
            </button>
          </div>
          {error ? (
            <p role="alert" className="px-3 py-3 text-sm text-danger">
              {error}
            </p>
          ) : items === null ? (
            <p className="px-3 py-3 text-sm text-muted">loading…</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-3 text-sm text-muted">Nothing yet. You&apos;ll hear here when work is assigned to you or someone comments on it.</p>
          ) : (
            <ul className="max-h-96 overflow-y-auto">
              {items.map((n) => (
                <li key={n.id} className={`border-b border-line px-3 py-2 last:border-b-0 ${n.readAt ? "" : "bg-surface-2"}`}>
                  <div className="flex items-start gap-2">
                    <span aria-hidden="true" className={n.readAt ? "invisible" : "text-accent"}>
                      ●
                    </span>
                    <div className="min-w-0 flex-1">
                      {n.projectId ? (
                        <Link href={`/projects/${n.projectId}`} onClick={() => !n.readAt && mark({ ids: [n.id] })} className="text-strong hover:text-accent">
                          {n.title}
                        </Link>
                      ) : (
                        <p className="text-strong">{n.title}</p>
                      )}
                      {n.body ? <p className="truncate text-xs text-muted">{n.body}</p> : null}
                      <p className="text-[11px] text-muted">
                        {when(n.createdAt)}
                        {n.readAt ? null : <span className="sr-only">, unread</span>}
                      </p>
                    </div>
                    {n.readAt ? null : (
                      <button type="button" onClick={() => mark({ ids: [n.id] })} className="font-mono text-[11px] text-muted hover:text-accent">
                        mark read
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
