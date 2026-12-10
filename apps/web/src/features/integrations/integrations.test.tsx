import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { IntegrationsSettings } from "./integrations-settings";
import { PendingChanges } from "./pending-changes";
import type { IntegrationsOverview, PendingAction } from "./types";

const overview = (over: Partial<IntegrationsOverview> = {}): IntegrationsOverview => ({
  emailNotifications: true,
  email: { driver: "smtp" },
  storage: { driver: "local", maxBytes: 26214400 },
  calendarFeed: { active: false, createdAt: null, lastUsedAt: null },
  mcp: { enabled: true, url: "http://api.test/api/v1/mcp" },
  tokens: [],
  ...over,
});

function settings(over: Partial<IntegrationsOverview> = {}) {
  const actions = {
    setEmailAction: vi.fn().mockResolvedValue({ ok: true, data: { emailNotifications: false } }),
    rotateFeedAction: vi.fn().mockResolvedValue({ ok: true, data: { url: "http://api.test/api/v1/calendar/wscal_secret.ics" } }),
    revokeFeedAction: vi.fn().mockResolvedValue({ ok: true, data: { revoked: true } }),
    createTokenAction: vi.fn().mockResolvedValue({ ok: true, data: { id: "tok_1", name: "laptop", scopes: ["tasks:read", "knowledge:read"], expiresAt: "2027-01-09T00:00:00Z", token: "wsp_secret" } }),
    revokeTokenAction: vi.fn().mockResolvedValue({ ok: true, data: { id: "tok_1" } }),
  };
  render(<IntegrationsSettings initial={overview(over)} {...actions} />);
  return actions;
}

describe("IntegrationsSettings", () => {
  it("turns email off", async () => {
    const { setEmailAction } = settings();
    const box = screen.getByRole("checkbox", { name: /Email me/ });
    await userEvent.click(box);
    expect(setEmailAction).toHaveBeenCalledWith({ emailNotifications: false });
    expect(box).not.toBeChecked();
  });

  it("shows the calendar link once and can turn it off", async () => {
    const { revokeFeedAction } = settings();
    await userEvent.click(screen.getByRole("button", { name: "create link" }));
    expect(await screen.findByLabelText("Calendar link")).toHaveTextContent("wscal_secret");
    await userEvent.click(screen.getByRole("button", { name: "turn off" }));
    expect(revokeFeedAction).toHaveBeenCalled();
    expect(screen.queryByLabelText("Calendar link")).not.toBeInTheDocument();
    expect(screen.getByText("no link")).toBeInTheDocument();
  });

  it("creates a scoped token, shows it once with a client config, and revokes it", async () => {
    const { createTokenAction, revokeTokenAction } = settings();
    const create = screen.getByRole("button", { name: "create token" });
    expect(create).toBeDisabled();
    await userEvent.type(screen.getByLabelText("token name"), "laptop");
    await userEvent.click(create);
    expect(createTokenAction).toHaveBeenCalledWith({ name: "laptop", scopes: ["tasks:read", "knowledge:read"], expiresInDays: 30 });
    expect(await screen.findByLabelText("Access token")).toHaveTextContent("wsp_secret");
    expect(screen.getByText(/"url": "http:\/\/api.test\/api\/v1\/mcp"/)).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Access tokens" });
    await userEvent.click(within(list).getByRole("button", { name: "revoke laptop" }));
    expect(revokeTokenAction).toHaveBeenCalledWith({ id: "tok_1" });
  });

  it("shows the API's refusal", async () => {
    const actions = settings();
    actions.rotateFeedAction.mockResolvedValueOnce({ ok: false, code: "INTERNAL", message: "WorkSphere is having trouble reaching its server." });
    await userEvent.click(screen.getByRole("button", { name: "create link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("trouble reaching");
  });
});

const proposal = (over: Partial<PendingAction> = {}): PendingAction => ({
  id: "act_1",
  tool: "create_task",
  status: "proposed",
  summary: 'Create task "Book the retro"',
  source: "mcp",
  projectId: "p_platform",
  result: null,
  expiresAt: "2099-01-01T10:15:00Z",
  createdAt: "2026-12-10T10:00:00Z",
  decidedAt: null,
  undoneAt: null,
  undoUntil: null,
  ...over,
});

describe("PendingChanges", () => {
  it("renders nothing when there is nothing to decide", () => {
    const { container } = render(<PendingChanges projectId="p_platform" initial={[]} decideAction={vi.fn()} listAction={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("confirms a proposal from an AI client, then offers undo", async () => {
    const decideAction = vi.fn().mockResolvedValue({ ok: true, data: { status: "confirmed", summary: "s", result: { key: "WS-150" } } });
    const listAction = vi.fn().mockResolvedValue({ ok: true, data: [proposal({ status: "confirmed", result: { key: "WS-150" }, undoUntil: "2099-01-01T00:00:00Z" })] });
    render(<PendingChanges projectId="p_platform" initial={[proposal()]} decideAction={decideAction} listAction={listAction} />);
    expect(screen.getByText("ai client")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: 'confirm: Create task "Book the retro"' }));
    expect(decideAction).toHaveBeenCalledWith({ actionId: "act_1", decision: "confirm" });
    expect(await screen.findByText(/Done: WS-150/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: 'undo: Create task "Book the retro"' }));
    expect(decideAction).toHaveBeenLastCalledWith({ actionId: "act_1", decision: "undo" });
  });

  it("shows why an undo was refused", async () => {
    const decideAction = vi.fn().mockResolvedValue({ ok: false, code: "CONFLICT", message: "WS-150 has been changed since it was created, so it wasn't removed." });
    const item = proposal({ status: "confirmed", undoUntil: "2099-01-01T00:00:00Z" });
    render(<PendingChanges projectId="p_platform" initial={[item]} decideAction={decideAction} listAction={vi.fn().mockResolvedValue({ ok: true, data: [item] })} />);
    await userEvent.click(screen.getByRole("button", { name: /undo/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("changed since");
  });
});
