import type { ComponentProps } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { liveBus } from "@/features/live/bus";
import { TriagePanel } from "./triage-panel";
import type { AgentRun } from "./types";

const base: AgentRun = {
  id: "run_1",
  projectId: "p_platform",
  kind: "triage",
  status: "queued",
  goal: "",
  version: 1,
  iterations: 0,
  expiresAt: "2026-12-11T09:00:00.000Z",
  error: null,
  facts: null,
  plan: [],
  rejected: [],
  planner: null,
  approvedIds: [],
  approvedBy: null,
  results: [],
  summary: null,
  escalation: null,
};
const planned: AgentRun = {
  ...base,
  status: "awaiting_approval",
  version: 5,
  iterations: 1,
  facts: { today: "2026-12-15", overdue: 3, workloadSource: "database" },
  planner: { mode: "model", model: "openai/gpt-oss-120b", attempts: 1, fallbackReason: null },
  rejected: [{ index: 3, reason: "WS-999 is not one of the overdue tasks" }],
  plan: [
    { id: "a1", type: "reassign", taskId: "t3", taskKey: "WS-131", title: "Workflow rule", version: 1, toUserId: "u_pm", toName: "Maya Manager", reason: "Jay has 4 open tasks" },
    { id: "a2", type: "set_due_date", taskId: "t5", taskKey: "WS-127", title: "Audit log export", version: 1, dueDate: "2026-12-22", reason: "3 days overdue" },
    { id: "a3", type: "comment", taskId: "t5", taskKey: "WS-127", title: "Audit log export", version: 1, body: "Is anything blocking it?", reason: "Ask about blockers" },
  ],
};

const setup = (initialRun: AgentRun | null, over: Partial<Record<"startAction" | "getAction" | "approveAction" | "cancelAction", ReturnType<typeof vi.fn>>> = {}) => {
  const actions = {
    startAction: vi.fn().mockResolvedValue({ ok: true, data: base }),
    getAction: vi.fn().mockResolvedValue({ ok: true, data: planned }),
    approveAction: vi.fn().mockResolvedValue({ ok: true, data: { ...planned, status: "executing", version: 6 } }),
    cancelAction: vi.fn().mockResolvedValue({ ok: true, data: { ...planned, status: "cancelled" } }),
    ...over,
  };
  render(<TriagePanel projectId="p_platform" initialRun={initialRun} {...(actions as unknown as Pick<ComponentProps<typeof TriagePanel>, keyof typeof actions>)} />);
  return actions;
};

describe("TriagePanel", () => {
  it("starts a run with the goal and follows it to the plan through live hints", async () => {
    const a = setup(null);
    await userEvent.type(screen.getByLabelText(/goal/), "get the beta back on track");
    await userEvent.click(screen.getByRole("button", { name: "plan fixes for overdue work" }));
    expect(a.startAction).toHaveBeenCalledWith({ projectId: "p_platform", goal: "get the beta back on track" });
    expect(await screen.findByText("queued…")).toBeInTheDocument();

    await act(async () => liveBus.emit({ type: "agent.run", runId: "run_1", status: "awaiting_approval" }));
    expect(a.getAction).toHaveBeenCalledWith({ runId: "run_1" });
    expect(await screen.findByText("waiting for your approval")).toBeInTheDocument();
    expect(screen.getByText("ai-planned")).toBeInTheDocument();
  });

  it("shows each proposed change with its reason, all ticked, and says what was dropped", () => {
    setup(planned);
    expect(screen.getByRole("checkbox", { name: /WS-131 reassign to Maya Manager/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /WS-127 move due date to 2026-12-22/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /comment: “Is anything blocking it\?”/ })).toBeChecked();
    expect(screen.getByText(/why: Jay has 4 open tasks/)).toBeInTheDocument();
    expect(screen.getByText(/1 suggestion was dropped because it failed the safety checks/)).toBeInTheDocument();
    expect(screen.getByText(/3 overdue tasks as of 2026-12-15/)).toBeInTheDocument();
  });

  it("applies only the ticked changes, with the run's version", async () => {
    const a = setup(planned);
    await userEvent.click(screen.getByRole("checkbox", { name: /comment/ }));
    await userEvent.click(screen.getByRole("button", { name: "apply 2 selected" }));
    expect(a.approveAction).toHaveBeenCalledWith({ runId: "run_1", version: 5, actionIds: ["a1", "a2"] });
    expect(await screen.findByText("applying approved changes…")).toBeInTheDocument();
  });

  it("can't approve an empty selection (invalid input)", async () => {
    const a = setup({ ...planned, plan: planned.plan.slice(0, 1) });
    await userEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "apply 0 selected" })).toBeDisabled();
    expect(a.approveAction).not.toHaveBeenCalled();
  });

  it("shows the conflict and reloads when someone else already decided (boundary case)", async () => {
    const a = setup(planned, {
      approveAction: vi.fn().mockResolvedValue({ ok: false, code: "CONFLICT", message: "This run changed since you loaded it. Reload and try again." }),
      getAction: vi.fn().mockResolvedValue({ ok: true, data: { ...planned, status: "cancelled" } }),
    });
    await userEvent.click(screen.getByRole("button", { name: "apply 3 selected" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This run changed since you loaded it");
    expect(a.getAction).toHaveBeenCalledWith({ runId: "run_1" });
    expect(await screen.findByText("discarded")).toBeInTheDocument();
  });

  it("reports the outcome, including what needs a person", () => {
    setup({
      ...planned,
      status: "escalated",
      summary: "1 of 2 approved actions done. Not done: WS-127 changed after the plan was made; left as is.",
      escalation: "Some actions were not applied; check them by hand.",
      results: [
        { actionId: "a1", status: "done", detail: "WS-131 reassigned to Maya Manager" },
        { actionId: "a2", status: "skipped", detail: "WS-127 changed after the plan was made; left as is" },
      ],
    });
    expect(screen.getByText("needs a person")).toBeInTheDocument();
    expect(screen.getByText("Some actions were not applied; check them by hand.")).toBeInTheDocument();
    expect(screen.getByText("WS-131 reassigned to Maya Manager")).toBeInTheDocument();
    // A finished run offers a new one.
    expect(screen.getByRole("button", { name: "plan fixes for overdue work" })).toBeInTheDocument();
  });

  it("says when the plan came from rules because the model was down (failure path)", () => {
    setup({ ...planned, planner: { mode: "rules", model: null, attempts: 1, fallbackReason: "model planner failed: timeout" } });
    expect(screen.getByText("rule-based plan, no ai")).toBeInTheDocument();
    expect(screen.getByText(/The AI planner was unavailable/)).toBeInTheDocument();
  });

  it("shows the API's message when starting fails", async () => {
    setup(null, { startAction: vi.fn().mockResolvedValue({ ok: false, code: "INTERNAL", message: "Background jobs are switched off, so the agent can't run." }) });
    await userEvent.click(screen.getByRole("button", { name: "plan fixes for overdue work" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Background jobs are switched off");
  });
});
