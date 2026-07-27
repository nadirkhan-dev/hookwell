import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3210);
const BASE_URL = `http://127.0.0.1:${PORT}`;

/**
 * Browser end-to-end tests.
 *
 * Playwright boots a real production server with its own database, so specs
 * exercise the same artefact a deployment runs. Browser binaries are large, so
 * these run in their own CI job rather than as part of `npm run verify`.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  timeout: 30_000,
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: `npx next start --port ${PORT}`,
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NODE_ENV: "production",
      ADMIN_TOKEN: "e2e-admin-token-0123456789abcdef",
      HOOKWELL_DB_PATH: "./data/e2e.db",
      FORWARD_ALLOW_PRIVATE: "true",
      CAPTURE_RATE_LIMIT: "1000",
    },
  },
});
