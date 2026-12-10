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

function setup(
  fetchImpl: typeof fetch,
  feedbackAction = vi.fn().mockResolvedValue({ ok: true, data: { rating: "up", correction: null } }),
  decisionAction = vi.fn().mockResolvedValue({ ok: true, data: { status: "confirmed", summary: "", result: { taskId: "tsk_1", key: "WS-146" } } }),
) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const onChanged = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <AssistantPanel
        projectId="p_platform"
        projectName="Platform v2"
        storageKey="test"
        modelLabel="demo model"
        feedbackAction={feedbackAction}
        decisionAction={decisionAction}
        onChanged={onChanged}
        fetchImpl={fetchImpl}
      />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), feedbackAction, decisionAction, onChanged };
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

describe("AssistantPanel: proposals and safety", () => {
  const proposalStream = () =>
    ndjson([
      { type: "meta", answerId: "ans_3", sources, notes: [], model: "fake-fixture", provider: "fake", promptVersion: "assistant.v3" },
      { type: "delta", text: "I can add that task. Confirm to create it." },
      { type: "proposal", actionId: "act_1", tool: "create_task", summary: 'Create task "Update the SSO checklist", high priority', args: {}, expiresAt: "2099-01-01T00:00:00Z" },
      { type: "done", citations: [], unknownKeys: [], redacted: [], blockedActions: 0 },
    ]);

  it("shows a proposal that changes nothing until confirmed, then links the new task", async () => {
    const { user, decisionAction, onChanged } = setup(vi.fn().mockResolvedValue(proposalStream()));
    await user.type(screen.getByLabelText("Your question"), "Create a task to update the SSO checklist{Enter}");
    const card = await screen.findByRole("region", { name: "Proposed change" });
    expect(card).toHaveTextContent('Create task "Update the SSO checklist", high priority');
    expect(decisionAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(decisionAction).toHaveBeenCalledWith({ actionId: "act_1", decision: "confirm" });
    expect(await screen.findByRole("link", { name: "WS-146" })).toHaveAttribute("href", "#task-WS-146");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Create task" })).toBeNull();
  });

  it("dismisses a proposal, and shows a refusal without losing the buttons", async () => {
    const refused = vi.fn().mockResolvedValueOnce({ ok: false, code: "CONFLICT", message: "This proposal has expired. Ask the assistant again." });
    refused.mockResolvedValueOnce({ ok: true, data: { status: "rejected", summary: "", result: null } });
    const { user, onChanged } = setup(vi.fn().mockResolvedValue(proposalStream()), undefined, refused);
    await user.type(screen.getByLabelText("Your question"), "Create a task{Enter}");
    await user.click(await screen.findByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This proposal has expired.");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(await screen.findByText("Dismissed. Nothing was changed.")).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("renders model output as plain text: no markup, scripts or links except real citations", async () => {
    const hostile = ndjson([
      { type: "meta", answerId: "ans_4", sources, model: "m", provider: "p", promptVersion: "assistant.v3" },
      { type: "delta", text: '<img src=x onerror="alert(1)"><script>alert(2)</script> [click](javascript:alert(3)) <a href="//evil">x</a> see [WS-131]' },
      { type: "done", citations: ["WS-131"], unknownKeys: [], redacted: ["link"], blockedActions: 1 },
    ]);
    const { user } = setup(vi.fn().mockResolvedValue(hostile));
    await user.type(screen.getByLabelText("Your question"), "hi{Enter}");
    await screen.findByRole("link", { name: "[WS-131]" });
    expect(document.querySelector("img, script, iframe, a[href^='javascript'], a[href*='evil']")).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["#task-WS-131"]);
    expect(screen.getByText(/<script>alert\(2\)<\/script>/)).toBeInTheDocument();
    expect(screen.getByText(/Links or personal details were removed/)).toBeInTheDocument();
    expect(screen.getByText(/tried an action it isn't allowed to take/)).toBeInTheDocument();
  });
});

