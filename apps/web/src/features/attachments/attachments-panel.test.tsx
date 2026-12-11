import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AttachmentsPanel, contentTypeOf } from "./attachments-panel";
import type { Attachment } from "./types";

const file = (name: string, type: string, size = 12) => new File([new Uint8Array(size)], name, { type });
const att = (over: Partial<Attachment> = {}): Attachment => ({
  id: "att_1",
  taskId: "t1",
  fileName: "spec.pdf",
  contentType: "application/pdf",
  sizeBytes: 2048,
  sha256: "a".repeat(64),
  status: "ready",
  uploadedBy: "u_member",
  uploadedByName: "Jay Member",
  createdAt: "2026-12-10T10:00:00Z",
  ...over,
});

function setup(over: Partial<Parameters<typeof AttachmentsPanel>[0]> = {}) {
  const startAction = vi.fn().mockResolvedValue({ ok: true, data: { attachment: att({ id: "att_2", status: "pending" }), upload: { url: "http://store.test/put", method: "PUT", headers: { "content-type": "application/pdf" }, expiresAt: "" } } });
  const completeAction = vi.fn().mockResolvedValue({ ok: true, data: att({ id: "att_2", fileName: "notes.pdf" }) });
  const deleteAction = vi.fn().mockResolvedValue({ ok: true, data: { attachmentId: "att_1" } });
  const put = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  const hash = vi.fn().mockResolvedValue("b".repeat(64));
  render(
    <AttachmentsPanel taskId="t1" initial={[att()]} enabled maxBytes={1024 * 1024} userId="u_member" canModerate={false} startAction={startAction} completeAction={completeAction} deleteAction={deleteAction} put={put} hash={hash} {...over} />,
  );
  return { startAction, completeAction, deleteAction, put, hash };
}

describe("AttachmentsPanel", () => {
  it("lists files with download links", () => {
    setup();
    expect(screen.getByRole("link", { name: "spec.pdf" })).toHaveAttribute("href", "/api/attachments/att_1/download");
    expect(screen.getByText(/2\.0 KB · Jay Member/)).toBeInTheDocument();
  });

  it("lets an auditor download but not upload or remove", () => {
    setup({ readOnly: true, canModerate: true });
    expect(screen.getByRole("link", { name: "spec.pdf" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/attach a file/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /remove/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/switched off/)).not.toBeInTheDocument();
  });

  it("hashes, uploads to the signed URL, then asks for the check (success path)", async () => {
    const { startAction, put, completeAction } = setup();
    await userEvent.upload(screen.getByLabelText(/attach a file/), file("notes.pdf", "application/pdf"));
    expect(await screen.findByText("notes.pdf attached.")).toBeInTheDocument();
    expect(startAction).toHaveBeenCalledWith({ taskId: "t1", fileName: "notes.pdf", contentType: "application/pdf", sizeBytes: 12, sha256: "b".repeat(64) });
    expect(put.mock.calls[0][0].url).toBe("http://store.test/put");
    expect(completeAction).toHaveBeenCalledWith({ attachmentId: "att_2" });
    expect(screen.getByRole("link", { name: "notes.pdf" })).toBeInTheDocument();
  });

  it("refuses unsupported or oversized files before uploading (invalid input)", async () => {
    const { startAction } = setup({ maxBytes: 10 });
    await userEvent.upload(screen.getByLabelText(/attach a file/), file("page.html", "text/html"), { applyAccept: false });
    expect(await screen.findByRole("alert")).toHaveTextContent("can't be attached");
    await userEvent.upload(screen.getByLabelText(/attach a file/), file("big.pdf", "application/pdf", 11));
    expect(await screen.findByRole("alert")).toHaveTextContent("at most 10 B");
    expect(startAction).not.toHaveBeenCalled();
  });

  it("explains a failed upload or a failed check (failure path)", async () => {
    const put = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
    const { completeAction } = setup({ put });
    await userEvent.upload(screen.getByLabelText(/attach a file/), file("notes.pdf", "application/pdf"));
    expect(await screen.findByRole("alert")).toHaveTextContent("didn't go through");
    expect(completeAction).not.toHaveBeenCalled();
  });

  it("only shows remove for your own files unless you moderate", async () => {
    const { deleteAction } = setup({ initial: [att(), att({ id: "att_9", fileName: "theirs.pdf", uploadedBy: "u_pm" })] });
    expect(screen.queryByRole("button", { name: "remove theirs.pdf" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "remove spec.pdf" }));
    expect(deleteAction).toHaveBeenCalledWith({ attachmentId: "att_1" });
    expect(await screen.findByText("spec.pdf removed.")).toBeInTheDocument();
  });

  it("says when uploads are switched off", () => {
    setup({ enabled: false });
    expect(screen.queryByLabelText(/attach a file/)).not.toBeInTheDocument();
    expect(screen.getByText(/switched off/)).toBeInTheDocument();
  });

  it("guesses the type of extension-only files", () => {
    expect(contentTypeOf(file("notes.md", ""))).toBe("text/markdown");
    expect(contentTypeOf(file("x.bin", ""))).toBe("application/octet-stream");
  });
});
