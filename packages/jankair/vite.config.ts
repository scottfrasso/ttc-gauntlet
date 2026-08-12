import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * The SPA half of the service. Fastify serves the build output from
 * `dist-web/` (see src/app.ts) — one process, no separate dev server, so
 * `pnpm dev` is just `vite build && tsx src/server.ts`.
 */
export default defineConfig({
  root: "src/frontend",
  plugins: [react()],
  build: {
    outDir: "../../dist-web",
    emptyOutDir: true,
  },
});
