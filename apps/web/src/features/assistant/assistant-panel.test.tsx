import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantPanel } from "./assistant-panel";

const sources = [
  { key: "WS-131", title: "Workflow rule", status: "in_progress", priority: "high", assignee: "Jay Member", dueDate: "2026-12-09", overdue: true },
];

function ndjson(events: unknown[]) {
  return new Response(events.map((e) => JSON.stringify(e)).join("\n") + "\n", { status: 200, headers: { "content-type": "application/x-ndjson" } });
}

const okStream = () =>
  ndjson([
    { type: "meta", answerId: "ans_1", sources, model: "fake-fixture", provider: "fake", promptVersion: "assistant.v1" },
    { type: "delta", text: "1 task is overdue: [WS-131] and " },
    { type: "delta", text: "[XX-9]." },
    { type: "done" },
  ]);

function setup(fetchImpl: typeof fetch, feedbackAction = vi.fn().mockResolvedValue({ ok: true, data: { rating: "up", correction: null } })) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AssistantPanel projectId="p_platform" projectName="Platform v2" storageKey="test" modelLabel="demo model" feedbackAction={feedbackAction} fetchImpl={fetchImpl} />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), feedbackAction };
}

beforeEach(() => sessionStorage.clear());

describe("AssistantPanel", () => {
  it("shows a streamed answer with links to the cited tasks only (success path)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(okStream());
    const { user } = setup(fetchImpl);
    await user.type(screen.getByLabelText("Your question"), "What's overdue?{Enter}");

    const link = await screen.findByRole("link", { name: "[WS-131]" });
    expect(link).toHaveAttribute("href", "#task-WS-131");
    // A key that isn't in the project is shown but not linked.
    expect(screen.queryByRole("link", { name: "[XX-9]" })).toBeNull();
    expect(screen.getByText(/based on 1 tasks/)).toBeInTheDocument();
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body).toEqual({ projectId: "p_platform", messages: [{ role: "user", content: "What's overdue?" }] });
  });

  it("says which descriptions and comments search added", async () => {
    const notes = [
      { ref: "WS-131", sourceType: "task", score: 0.4 },
      { ref: "WS-131", sourceType: "comment", score: 0.3 },
      { ref: "WS-131", sourceType: "comment", score: 0.2 },
    ];
    const stream = ndjson([
      { type: "meta", answerId: "ans_2", sources, notes, model: "fake-fixture", provider: "fake", promptVersion: "assistant.v2" },
      { type: "delta", text: "From the notes on [WS-131]: a stub." },
      { type: "done" },
    ]);
    const { user } = setup(vi.fn().mockResolvedValue(stream));
    await user.type(screen.getByLabelText("Your question"), "How does the label rule work?{Enter}");
    await screen.findByRole("link", { name: "[WS-131]" });
    expect(screen.getByText("also read the description of WS-131, a comment on WS-131")).toBeInTheDocument();
  });

  it("blocks an empty question without calling the server (invalid input)", async () => {
    const fetchImpl = vi.fn();
    const { user } = setup(fetchImpl);
    await user.click(screen.getByRole("button", { name: "ask" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Type a question first.");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("shows the server's safe message when the request is refused (failure path)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ error: { code: "NOT_FOUND", message: "Project not found." } }, { status: 404 }));
    const { user } = setup(fetchImpl);
    await user.type(screen.getByLabelText("Your question"), "hi{Enter}");
    expect(await screen.findByText("Project not found.")).toBeInTheDocument();
  });

  it("shows a stream error event as a message", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ndjson([{ type: "error", message: "The assistant is unavailable right now." }]));
    const { user } = setup(fetchImpl);
    await user.type(screen.getByLabelText("Your question"), "hi{Enter}");
    expect(await screen.findByText("The assistant is unavailable right now.")).toBeInTheDocument();
  });

  it("lets the user stop an answer in progress", async () => {
    let signal: AbortSignal | undefined;
    const fetchImpl = vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal!;
      return new Promise<Response>((_, reject) => signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }) as unknown as typeof fetch;
    const { user } = setup(fetchImpl);
    await user.type(screen.getByLabelText("Your question"), "hi{Enter}");
    await user.click(await screen.findByRole("button", { name: "stop" }));
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByText("stopped")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ask" })).toBeInTheDocument();
  });

  it("saves a rating and a correction, and sends the correction as history", async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(okStream()));
    const feedbackAction = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: { rating: "down", correction: "Two tasks are overdue." } });
    const { user } = setup(fetchImpl, feedbackAction);
    await user.type(screen.getByLabelText("Your question"), "What's overdue?{Enter}");
    await screen.findByRole("link", { name: "[WS-131]" });

    await user.click(screen.getByRole("button", { name: "correct this answer" }));
    await user.type(screen.getByLabelText("What should the answer say?"), "Two tasks are overdue.");
    await user.click(screen.getByRole("button", { name: "save correction" }));

    await waitFor(() => expect(screen.getByText("Your correction")).toBeInTheDocument());
    expect(feedbackAction.mock.calls[0][0]).toEqual({ answerId: "ans_1", rating: "down", correction: "Two tasks are overdue." });

    await user.type(screen.getByLabelText("Your question"), "And next?{Enter}");
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body).messages).toEqual([
      { role: "user", content: "What's overdue?" },
      { role: "assistant", content: "Two tasks are overdue." },
      { role: "user", content: "And next?" },
    ]);
  });
});
