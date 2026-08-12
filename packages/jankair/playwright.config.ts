import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * Playwright drives the built SPA against a real server (`pnpm e2e` runs
 * `vite build` first). Chromium only.
 *
 * Workers are pinned to 1: the chaos program, the booking store and the
 * event log are process-global, so specs that install different trap
 * configurations must not overlap.
 */
const PORT = Number(process.env.JANKAIR_E2E_PORT ?? 7111);

export default defineConfig({
  testDir: "test/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node --import tsx src/server.ts",
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      JANKAIR_PORT: String(PORT),
      JANKAIR_SEED: "1337",
      // Keep e2e event logs out of the shared ./data directory.
      DATA_DIR: resolve(import.meta.dirname, "test-results/data"),
    },
  },
});
