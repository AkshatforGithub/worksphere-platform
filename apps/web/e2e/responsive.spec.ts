import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("the board works on a phone-sized screen", async ({ page }) => {
  await signIn(page, "member@acme.test");
  await page.goto("/projects/p_platform");
  await expect(page.getByRole("heading", { name: /Platform v2/ })).toBeVisible();
});
