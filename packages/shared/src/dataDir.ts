import { resolve } from "node:path";

/**
 * Resolves the directory where per-service JSONL event logs should live
 * (docs/contracts.md: `./data/<service>-events.jsonl`).
 *
 * Honors `DATA_DIR` when set (returned as-is, absolute or relative).
 * Otherwise falls back to `"data"` resolved against the current working
 * directory — which is only the repo root if the process was *started*
 * from the repo root. Both docker-compose.yml services set
 * `DATA_DIR=/app/data` explicitly for this reason: `pnpm --filter <pkg>
 * exec/run` (used by both the Dockerfiles and local `pnpm --filter <pkg>
 * dev`) sets the package directory as cwd, not the repo root, so an
 * unset `DATA_DIR` would otherwise scatter logs under
 * `packages/<pkg>/data`. Anything invoking this locally outside of
 * compose should set `DATA_DIR` (e.g. to the repo-root `./data`) if it
 * needs logs to land in the shared location.
 */
export function dataDir(): string {
  return process.env.DATA_DIR ?? resolve("data");
}
