import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test.describe("core flows", () => {
  test("signed-out visitors are sent to the login page", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard/);
  });

  test("a project manager opens the board and a task", async ({ page }) => {
    await signIn(page, "pm@acme.test");
    await page.goto("/projects/p_platform");
    await expect(page.getByRole("heading", { name: /Platform v2/ })).toBeVisible();
    await expect(page.getByText("WS-131").first()).toBeVisible();
    await page.goto("/projects/p_platform/tasks/t3");
    await expect(page.getByRole("heading", { name: /Workflow rule: auto-assign reviewer/ })).toBeVisible();
  });

  test("the assistant answers with cited tasks", async ({ page }) => {
    await signIn(page, "pm@acme.test");
    await page.goto("/projects/p_platform");
    await page.getByRole("button", { name: "ask assistant" }).click();
    await page.getByLabel("Your question").fill("Which tasks are overdue?");
    await page.getByRole("button", { name: "ask", exact: true }).click();
    await expect(page.getByRole("log", { name: "Conversation" })).toContainText("WS-", { timeout: 90_000 });
  });

  test("an auditor can read the audit log but gets no assistant", async ({ page }) => {
    await signIn(page, "auditor@acme.test");
    await page.goto("/projects/p_platform");
    await expect(page.getByText("read-only", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "ask assistant" })).toHaveCount(0);
    await page.goto("/audit");
    await expect(page.getByRole("heading", { name: /audit/i })).toBeVisible();
  });

  test("another organization's project is not found", async ({ page }) => {
    await signIn(page, "member@acme.test");
    await page.goto("/projects/p_fleet");
    // Streamed pages can't change the status after the first byte, so check what the person sees.
    await expect(page.getByText("not found")).toBeVisible();
    await expect(page.getByText(/Fleet tracking|GPS/)).toHaveCount(0);
  });
});
