/**
 * End-to-end tests in a real browser against a running WorkSphere (web + API with
 * the seeded demo data). Point E2E_BASE_URL at it:
 *   E2E_BASE_URL=http://localhost:3100 npm run e2e -w web       (docker compose stack)
 *   E2E_BASE_URL=https://worksphere-platform-ten.vercel.app npm run e2e -w web
 * Uses the installed Google Chrome; set E2E_CHANNEL=chromium after `npx playwright install chromium`.
 */
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 30_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3100",
    channel: process.env.E2E_CHANNEL ?? "chrome",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: process.env.E2E_CHANNEL ?? "chrome" } },
    { name: "mobile", use: { ...devices["Pixel 7"], channel: process.env.E2E_CHANNEL ?? "chrome" }, testMatch: /responsive/ },
  ],
});
