import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import RouteError from "@/app/error";
import { TextField } from "./form-field";

describe("route error boundary", () => {
  it("shows a safe message and the digest, never the raw error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reset = vi.fn();
    const error = Object.assign(new Error("relation \"users\" does not exist at /srv/app/db.ts:42"), { digest: "abc123" });
    render(<RouteError error={error} reset={reset} />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("something went wrong");
    expect(alert).toHaveTextContent("ref: abc123");
    expect(alert).not.toHaveTextContent(/relation|db\.ts|users/);

    await userEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(reset).toHaveBeenCalledOnce();
  });
});

describe("TextField", () => {
  it("describes the field with its hint when there is no error", () => {
    render(<TextField label="Key" hint="2–6 letters" />);
    expect(screen.getByLabelText(/key/i)).toHaveAccessibleDescription("2–6 letters");
  });

  it("links the label, hint and error for assistive tech", () => {
    render(<TextField label="Key" hint="2–6 letters" error="Key must be 2–6 letters" required />);
    const input = screen.getByLabelText(/key/i);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-required", "true");
    // Every id in aria-describedby must exist; the hint is replaced by the error.
    for (const id of input.getAttribute("aria-describedby")!.split(" ")) expect(document.getElementById(id)).not.toBeNull();
    expect(input).toHaveAccessibleDescription("Key must be 2–6 letters");
  });
});
