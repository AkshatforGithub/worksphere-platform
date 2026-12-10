import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { liveBus } from "@/features/live/bus";
import { NotificationBell } from "./notification-bell";
import type { NotificationItem } from "./types";

const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({
  id: "ntf_1",
  type: "task.assigned",
  title: "Maya Manager assigned you WS-146",
  body: "WS-146: Write the release notes",
  projectId: "p_platform",
  taskId: "t1",
  readAt: null,
  createdAt: new Date().toISOString(),
  ...over,
});

const setup = (items: NotificationItem[] = [item()], unread = 1) => {
  const listAction = vi.fn().mockResolvedValue({ ok: true, data: { items, unread } });
  const markReadAction = vi.fn().mockResolvedValue({ ok: true, data: { marked: 1, unread: 0 } });
  render(<NotificationBell initialUnread={unread} listAction={listAction} markReadAction={markReadAction} />);
  return { listAction, markReadAction };
};

describe("NotificationBell", () => {
  it("shows the unread count and lists notifications when opened", async () => {
    const { listAction } = setup();
    const bell = screen.getByRole("button", { name: "Notifications, 1 unread" });
    await userEvent.click(bell);
    expect(bell).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("region", { name: "Notifications" });
    expect(await within(panel).findByRole("link", { name: "Maya Manager assigned you WS-146" })).toHaveAttribute("href", "/projects/p_platform");
    expect(within(panel).getByText(/unread/)).toBeInTheDocument();
    expect(listAction).toHaveBeenCalledTimes(1);
  });

  it("marks everything read", async () => {
    const { markReadAction } = setup();
    await userEvent.click(screen.getByRole("button", { name: /Notifications/ }));
    await screen.findByRole("link", { name: /assigned you/ });
    await userEvent.click(screen.getByRole("button", { name: "mark all read" }));
    expect(markReadAction).toHaveBeenCalledWith({ all: true });
    expect(await screen.findByRole("button", { name: "Notifications" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "mark read" })).not.toBeInTheDocument();
  });

  it("updates the count from live hints without reloading", async () => {
    setup([], 0);
    expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument();
    act(() => liveBus.emit({ type: "notification", unread: 4 }));
    expect(screen.getByRole("button", { name: "Notifications, 4 unread" })).toBeInTheDocument();
  });

  it("closes with Escape and returns focus to the bell (keyboard)", async () => {
    setup([], 0);
    const bell = screen.getByRole("button", { name: "Notifications" });
    await userEvent.click(bell);
    expect(await screen.findByText(/Nothing yet/)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
    expect(bell).toHaveFocus();
  });

  it("shows the server's message when the list can't be loaded (failure path)", async () => {
    const listAction = vi.fn().mockResolvedValue({ ok: false, code: "INTERNAL", message: "Something went wrong. Try again." });
    render(<NotificationBell initialUnread={0} listAction={listAction} markReadAction={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
  });
});
