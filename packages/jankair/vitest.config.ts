import { defineConfig } from "vitest/config";

/** Backend unit tests only — Playwright owns `test/e2e/*.spec.ts`. */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
