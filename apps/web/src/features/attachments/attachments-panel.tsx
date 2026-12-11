"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/feedback";
import type { ActionResult } from "@/lib/action-result";
import { ACCEPTED_TYPES, formatBytes, type Attachment, type SignedUpload } from "./types";

type Props = {
  taskId: string;
  initial: Attachment[];
  /** False when storage is switched off: files can still be listed, not added. */
  enabled: boolean;
  maxBytes: number;
  userId: string;
  /** Owners and project managers may remove anyone's file (the API enforces it). */
  canModerate: boolean;
  /** Auditors see and download files but can't add or remove them (the API enforces it). */
  readOnly?: boolean;
  startAction: (input: { taskId: string; fileName: string; contentType: string; sizeBytes: number; sha256: string }) => Promise<ActionResult<{ attachment: Attachment; upload: SignedUpload }>>;
  completeAction: (input: { attachmentId: string }) => Promise<ActionResult<Attachment>>;
  deleteAction: (input: { attachmentId: string }) => Promise<ActionResult<{ attachmentId: string }>>;
  /** Overridable in tests. */
  hash?: (file: File) => Promise<string>;
  put?: (upload: SignedUpload, file: File) => Promise<Response>;
};

const EXTENSION_TYPES: Record<string, string> = { md: "text/markdown", csv: "text/csv", txt: "text/plain", json: "application/json" };

/** Browsers leave `type` empty for some files; fall back on the extension for the common ones. */
export function contentTypeOf(file: File): string {
  if (file.type) return file.type.toLowerCase();
  return EXTENSION_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

export async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const defaultPut = (upload: SignedUpload, file: File) => fetch(upload.url, { method: upload.method, headers: upload.headers, body: file });

type Step = "hashing" | "uploading" | "checking";
const STEP_TEXT: Record<Step, string> = { hashing: "reading the file…", uploading: "uploading…", checking: "checking the upload…" };

/**
 * Task files. The upload goes straight from the browser to storage through a
 * short-lived signed URL; WorkSphere then checks the size and SHA-256 before
 * the file appears for everyone.
 */
export function AttachmentsPanel({ taskId, initial, enabled, maxBytes, userId, canModerate, readOnly = false, startAction, completeAction, deleteAction, hash = sha256Hex, put = defaultPut }: Props) {
  const [files, setFiles] = useState(initial);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setError(null);
    setNotice(null);
    const contentType = contentTypeOf(file);
    if (!(ACCEPTED_TYPES as readonly string[]).includes(contentType)) return setError("This file type can't be attached. Use PDF, images, text, CSV, JSON, ZIP or Office files.");
    if (file.size === 0) return setError("The file is empty.");
    if (file.size > maxBytes) return setError(`Files can be at most ${formatBytes(maxBytes)}.`);
    try {
      setStep("hashing");
      const sha256 = await hash(file);
      const started = await startAction({ taskId, fileName: file.name, contentType, sizeBytes: file.size, sha256 });
      if (!started.ok) return setError(started.fieldErrors ? (Object.values(started.fieldErrors)[0] ?? started.message) : started.message);
      setStep("uploading");
      const res = await put(started.data.upload, file).catch(() => null);
      if (!res || !res.ok) return setError("The upload didn't go through. Check your connection and try again.");
      setStep("checking");
      const done = await completeAction({ attachmentId: started.data.attachment.id });
      if (!done.ok) return setError(done.message);
      setFiles((list) => [...list, done.data]);
      setNotice(`${done.data.fileName} attached.`);
    } finally {
      setStep(null);
      if (input.current) input.current.value = "";
    }
  };

  const remove = (a: Attachment) =>
    start(async () => {
      setError(null);
      const res = await deleteAction({ attachmentId: a.id });
      if (!res.ok) return setError(res.message);
      setFiles((list) => list.filter((f) => f.id !== a.id));
      setNotice(`${a.fileName} removed.`);
    });

  const busy = step !== null;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold text-strong">files</h2>
        <span className="text-xs text-muted">{files.length}</span>
      </div>
      {files.length === 0 ? (
        <div className="mt-3">
          <EmptyState title="no files yet">{enabled && !readOnly ? "Attach specs, screenshots or exports." : null}</EmptyState>
        </div>
      ) : (
        <ul aria-label="Attached files" className="mt-3 divide-y divide-line">
          {files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-2 py-2">
              <a href={`/api/attachments/${encodeURIComponent(f.id)}/download`} className="min-w-0 flex-1 truncate font-mono text-accent hover:underline">
                {f.fileName}
              </a>
              <span className="text-xs text-muted">
                {formatBytes(f.sizeBytes)} · {f.uploadedByName}
              </span>
              {!readOnly && (f.uploadedBy === userId || canModerate) ? (
                <Button variant="ghost" aria-label={`remove ${f.fileName}`} disabled={pending || busy} onClick={() => remove(f)}>
                  remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {readOnly ? null : enabled ? (
        <div className="mt-3 border-t border-line pt-3">
          <label className="flex flex-col gap-1 text-xs text-muted">
            attach a file (up to {formatBytes(maxBytes)})
            <input
              ref={input}
              type="file"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
              }}
              className="text-sm text-text file:mr-3 file:border file:border-line file:bg-surface-2 file:px-2 file:py-1 file:font-mono file:text-xs"
            />
          </label>
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted">File uploads are switched off on this server.</p>
      )}

      <div aria-live="polite" className="mt-2 text-sm">
        {step ? <p className="font-mono text-muted">{STEP_TEXT[step]}</p> : null}
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
        {notice && !error ? <p className="text-ok">{notice}</p> : null}
      </div>
    </Card>
  );
}
