import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RulesPanel } from "./rules-panel";
import { describeRule, type WorkflowRule } from "./types";

const rule = (over: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id: "wfr_review",
  projectId: "p_platform",
  name: "Tell managers about reviews",
  trigger: "task.status_changed",
  conditions: { status: "review" },
  action: { type: "notify", target: "project_managers" },
  enabled: true,
  version: 1,
  createdByName: "Maya Manager",
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
  lastRunAt: null,
  runsApplied: 0,
  ...over,
});

const people = [
  { id: "u_member", name: "Jay Member", role: "member" },
  { id: "u_pm", name: "Maya Manager", role: "project_manager" },
];

function setup(over: { canManage?: boolean; initial?: WorkflowRule[] } = {}) {
  const actions = {
    createAction: vi.fn().mockResolvedValue({ ok: true, data: rule({ id: "wfr_new", name: "Assign urgent work", action: { type: "assign", userId: "u_member" }, conditions: { priority: "high" }, trigger: "task.created" }) }),
    setEnabledAction: vi.fn().mockResolvedValue({ ok: true, data: rule({ enabled: false, version: 2 }) }),
    deleteAction: vi.fn().mockResolvedValue({ ok: true, data: { ruleId: "wfr_review" } }),
    runsAction: vi.fn().mockResolvedValue({ ok: true, data: [{ id: "x1", eventId: "act_1", outcome: "applied", detail: "Notified 1 person.", createdAt: "2026-12-10T09:30:00Z" }] }),
  };
  render(<RulesPanel projectId="p_platform" initial={over.initial ?? [rule()]} people={people} canManage={over.canManage ?? true} {...actions} />);
  return actions;
}

describe("describeRule", () => {
  it("reads as a sentence", () => {
    expect(describeRule(rule())).toBe("When a task changes status and status is review, notify project managers.");
    expect(describeRule(rule({ trigger: "task.created", conditions: {}, action: { type: "assign", userId: "u_member" } }), { u_member: "Jay Member" })).toBe(
      "When a task is created, assign it to Jay Member.",
    );
  });
});

describe("RulesPanel", () => {
  it("creates a rule from the form", async () => {
    const { createAction } = setup();
    const form = screen.getByRole("form", { name: "New workflow rule" });
    await userEvent.type(within(form).getByLabelText(/Name/), "Assign urgent work");
    await userEvent.selectOptions(within(form).getByLabelText(/When/), "task.created");
    await userEvent.selectOptions(within(form).getByLabelText("If priority is"), "high");
    await userEvent.selectOptions(within(form).getByLabelText(/Then/), "assign");
    await userEvent.selectOptions(within(form).getByLabelText(/Assign to/), "u_member");
    await userEvent.click(within(form).getByRole("button", { name: "save rule" }));

    expect(createAction).toHaveBeenCalledWith({
      projectId: "p_platform",
      values: expect.objectContaining({ name: "Assign urgent work", trigger: "task.created", priority: "high", actionType: "assign", userId: "u_member" }),
    });
    expect(await screen.findByText("When a task is created and priority is high, assign it to Jay Member.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent('Rule "Assign urgent work" saved');
  });

  it("shows field errors without calling the server", async () => {
    const { createAction } = setup();
    await userEvent.selectOptions(screen.getByLabelText(/Then/), "assign");
    await userEvent.click(screen.getByRole("button", { name: "save rule" }));
    expect(await screen.findByText("Name must be at least 2 characters")).toBeInTheDocument();
    expect(screen.getByText("Choose who gets the task")).toBeInTheDocument();
    expect(createAction).not.toHaveBeenCalled();
  });

  it("pauses, shows history and deletes", async () => {
    const { setEnabledAction, runsAction, deleteAction } = setup();
    await userEvent.click(screen.getByRole("button", { name: "pause Tell managers about reviews" }));
    expect(setEnabledAction).toHaveBeenCalledWith({ ruleId: "wfr_review", version: 1, enabled: false });
    expect(await screen.findByText("paused")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "history" }));
    expect(runsAction).toHaveBeenCalledWith({ ruleId: "wfr_review" });
    expect(await screen.findByRole("list", { name: "History of Tell managers about reviews" })).toHaveTextContent("Notified 1 person.");

    await userEvent.click(screen.getByRole("button", { name: "delete Tell managers about reviews" }));
    expect(deleteAction).toHaveBeenCalledWith({ ruleId: "wfr_review" });
    expect(await screen.findByText("no rules yet")).toBeInTheDocument();
  });

  it("shows a conflict instead of overwriting someone else's change", async () => {
    const { setEnabledAction } = setup();
    setEnabledAction.mockResolvedValueOnce({ ok: false, code: "CONFLICT", message: "Someone else changed this rule. Reload it and try again." });
    await userEvent.click(screen.getByRole("button", { name: "pause Tell managers about reviews" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Someone else changed this rule");
    expect(screen.getByText("on")).toBeInTheDocument();
  });

  it("is read-only for people who can't manage rules", () => {
    setup({ canManage: false });
    expect(screen.queryByRole("form", { name: "New workflow rule" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pause|delete/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "history" })).toBeInTheDocument();
  });
});
