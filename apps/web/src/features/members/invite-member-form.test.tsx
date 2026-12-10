import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionResult } from "@/lib/action-result";
import { InviteMemberForm } from "./invite-member-form";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }) }));

function renderForm(action: (input: unknown) => Promise<ActionResult<{ email: string }>>) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <InviteMemberForm action={action} />
    </QueryClientProvider>,
  );
  return { email: screen.getByLabelText(/email/i), role: screen.getByLabelText(/role/i), submit: screen.getByRole("button", { name: /send invite/i }) };
}

beforeEach(() => refresh.mockClear());

describe("InviteMemberForm", () => {
  it("submits valid input and confirms (success path)", async () => {
    const action = vi.fn().mockResolvedValue({ ok: true, data: { email: "new@acme.test" } });
    const { email, role, submit } = renderForm(action);
    await userEvent.type(email, "New@Acme.test");
    await userEvent.selectOptions(role, "project_manager");
    await userEvent.click(submit);

    expect(await screen.findByRole("status")).toHaveTextContent("Invitation recorded for new@acme.test");
    // The schema normalises the email before it reaches the server.
    expect(action.mock.calls[0][0]).toEqual({ email: "new@acme.test", role: "project_manager" });
    expect(refresh).toHaveBeenCalled();
  });

  it("blocks an invalid email before calling the server (invalid input)", async () => {
    const action = vi.fn();
    const { email, submit } = renderForm(action);
    await userEvent.type(email, "not-an-email");
    await userEvent.click(submit);

    expect(await screen.findByText("Enter a valid email address")).toBeInTheDocument();
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email.getAttribute("aria-describedby")).toBeTruthy();
    expect(action).not.toHaveBeenCalled();
  });

  it("shows a server-side field error on the field (conflict)", async () => {
    const action = vi.fn().mockResolvedValue({
      ok: false, code: "CONFLICT", message: "dup", fieldErrors: { email: "Already a member or invited" },
    });
    const { email, submit } = renderForm(action);
    await userEvent.type(email, "member@acme.test");
    await userEvent.click(submit);
    expect(await screen.findByText("Already a member or invited")).toBeInTheDocument();
  });

  it("shows the server's message when permission is denied (authorization)", async () => {
    const action = vi.fn().mockResolvedValue({ ok: false, code: "FORBIDDEN", message: "Only organization owners can invite members." });
    const { email, submit } = renderForm(action);
    await userEvent.type(email, "a@acme.test");
    await userEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("Only organization owners can invite members.");
  });

  it("shows a safe message when the request itself fails (failure path)", async () => {
    const action = vi.fn().mockRejectedValue(new Error("ECONNRESET at db.internal:5432 password=hunter2"));
    const { email, submit } = renderForm(action);
    await userEvent.type(email, "a@acme.test");
    await userEvent.click(submit);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We couldn't reach the server");
    expect(alert).not.toHaveTextContent(/ECONNRESET|hunter2|5432/);
  });

  it("disables the button while the request is in flight", async () => {
    let resolve!: (v: ActionResult<{ email: string }>) => void;
    const action = vi.fn(() => new Promise<ActionResult<{ email: string }>>((r) => (resolve = r)));
    const { email, submit } = renderForm(action);
    await userEvent.type(email, "a@acme.test");
    await userEvent.click(submit);
    await waitFor(() => expect(screen.getByRole("button", { name: /inviting/i })).toBeDisabled());
    resolve({ ok: true, data: { email: "a@acme.test" } });
    await screen.findByRole("status");
  });
});
