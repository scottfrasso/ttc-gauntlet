# JankAir calibration (placeholder)

Calibrating the traps against a baseline Browser Use agent is a MANUAL
step that has not been run yet. Nothing in this package has been tuned
against a real agent; the trap difficulty is currently a design
judgement, not a measurement.

## Procedure (to run later)

1. Build and start the service (`pnpm --filter @gauntlet/jankair build`,
   then `pnpm --filter @gauntlet/jankair start`, or `docker compose up
   jankair`). Note the `JANKAIR_SEED` in use.
2. Install a known chaos program via `POST /api/admin/chaos` — record the
   exact JSON, including `seed`, `traps` and `trapParams`.
3. Point a baseline Browser Use agent at `http://localhost:7002` with a
   fixed task ("book the cheapest WAW->LIS flight on <date> for 2
   passengers, then cancel it"). Use `POST /api/admin/reset` between
   attempts.
4. Record, per trap, whether the agent got through it, needed retries, or
   failed outright — `GET /api/admin/events` and `GET
   /api/admin/bookings` are the ground truth for what actually happened,
   not the agent's own narration.
5. Adjust trap parameters (or which traps a scenario arms) so the
   baseline agent lands in the intended difficulty band, then re-run.

## What MUST be documented after the run

- Browser Use version and its exact configuration.
- The model used (name and version) and its settings.
- `JANKAIR_SEED` and the full chaos program JSON.
- Per-trap outcome (passed / retried / blocked) and the wall-clock time
  the run took.
- Any trap parameter changed as a result, and why.
