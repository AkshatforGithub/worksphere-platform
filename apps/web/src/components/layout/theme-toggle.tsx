"use client";

import { useSyncExternalStore } from "react";

const KEY = "ws-mode";
type Mode = "dark" | "light";

function read(): Mode {
  return document.documentElement.dataset.mode === "light" ? "light" : "dark";
}

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
  return () => observer.disconnect();
}

/** Applies the saved mode before first paint (rendered in <head>) to avoid a flash. */
export const themeInitScript = `try{var m=localStorage.getItem("${KEY}");if(m==="light"||m==="dark")document.documentElement.dataset.mode=m}catch(e){}`;

export function ThemeToggle() {
  const mode = useSyncExternalStore(subscribe, read, () => "dark" as Mode);
  const next: Mode = mode === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => {
        document.documentElement.dataset.mode = next;
        try {
          localStorage.setItem(KEY, next);
        } catch {
          /* storage unavailable: the toggle still works for this page view */
        }
      }}
      className="rounded-ws border border-line px-2 py-1 font-mono text-xs text-muted hover:text-strong"
      aria-label={`Switch to ${next} mode`}
    >
      ◐ {next}
    </button>
  );
}
